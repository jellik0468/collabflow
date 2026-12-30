import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { prisma } from "../src/auth.js";

const users: string[] = [];
const workspaces: string[] = [];
const fields = { title: " Retry-safe delivery ", description: " A retained draft. ", status: "TODO", priority: "HIGH", dueDate: "2027-01-15", assigneeId: null };
async function actor() {
  const user = await prisma.user.create({ data: { name: "Creation Tester", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
  users.push(user.id);
  const token = randomBytes(32).toString("base64url");
  await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
  const client = request.agent(app);
  const cookie = `collabflow_session=${token}`;
  return { user, post: (path: string) => client.post(path).set("Cookie", cookie), get: (path: string) => client.get(path).set("Cookie", cookie), patch: (path: string) => client.patch(path).set("Cookie", cookie), delete: (path: string) => client.delete(path).set("Cookie", cookie) };
}
async function seed() {
  const owner = await actor();
  const workspace = await prisma.workspace.create({ data: { name: "Creation tests", members: { create: { userId: owner.user.id, role: "OWNER" } } } });
  workspaces.push(workspace.id);
  const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Delivery" } });
  return { owner, workspace, project, path: `/api/workspaces/${workspace.id}/projects/${project.id}/tasks` };
}
afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: workspaces } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

it("serializes concurrent creation retries into one task, receipt and assignment notification", async () => {
  const { owner, project, path } = await seed();
  const key = randomUUID(); const payload = { ...fields, assigneeId: owner.user.id };
  const responses = await Promise.all(Array.from({ length: 8 }, () => owner.post(path).set("Idempotency-Key", key).send(payload)));
  expect(responses.map(response => response.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 201]);
  const ids = new Set(responses.map(response => response.body.task.id));
  expect(ids.size).toBe(1);
  expect(responses[0].body.task.title).toBe("Retry-safe delivery");
  expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(1);
  expect(await prisma.taskCreation.count({ where: { projectId: project.id } })).toBe(1);
  expect(await prisma.notification.count({ where: { task: { projectId: project.id }, kind: "TASK_ASSIGNED" } })).toBe(1);
  // Header casing and JSON property order do not create a new intent.
  const replay = await owner.post(path).set("Idempotency-Key", key.toUpperCase()).send(Object.fromEntries(Object.entries(payload).reverse())).expect(200);
  expect(ids.has(replay.body.task.id)).toBe(true);
});

it("returns current saved data, rejects revised payloads and never resurrects a removed task", async () => {
  const { owner, project, path } = await seed(); const key = randomUUID();
  const { body: { task } } = await owner.post(path).set("Idempotency-Key", key).send(fields).expect(201);
  await owner.patch(`${path}/${task.id}/status`).send({ status: "DONE" }).expect(200);
  const replay = await owner.post(path).set("Idempotency-Key", key).send(fields).expect(200);
  expect(replay.body.task).toMatchObject({ id: task.id, status: "DONE", version: 2 });
  const conflict = await owner.post(path).set("Idempotency-Key", key).send({ ...fields, title: "Revised draft" }).expect(409);
  expect(conflict.body.savedTaskId).toBe(task.id);
  expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(1);
  await owner.delete(`${path}/${task.id}`).send({}).expect(204);
  await owner.post(path).set("Idempotency-Key", key).send(fields).expect(410);
  expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(0);
  expect((await prisma.taskCreation.findFirstOrThrow({ where: { projectId: project.id } })).taskId).toBeNull();
  await owner.post(path).set("Idempotency-Key", randomUUID()).send(fields).expect(201);
  expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(1);
});

it("scopes receipts by actor and project and checks current membership and archive access", async () => {
  const { owner, workspace, project, path } = await seed(); const key = randomUUID();
  const member = await actor(); const outsider = await actor();
  const first = await owner.post(path).set("Idempotency-Key", key).send(fields).expect(201);
  await outsider.post(path).set("Idempotency-Key", key).send(fields).expect(404, { error: "Project or task unavailable." });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: member.user.id } });
  const second = await member.post(path).set("Idempotency-Key", key).send(fields).expect(201);
  expect(second.body.task.id).not.toBe(first.body.task.id);
  const another = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Another project" } });
  const anotherPath = path.replace(project.id, another.id);
  await owner.post(anotherPath).set("Idempotency-Key", key).send(fields).expect(201);
  await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: owner.user.id } } });
  await owner.post(path).set("Idempotency-Key", key).send(fields).expect(404, { error: "Project or task unavailable." });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: owner.user.id, role: "OWNER" } });
  await prisma.project.update({ where: { id: project.id }, data: { archivedAt: new Date() } });
  await owner.post(path).set("Idempotency-Key", key).send(fields).expect(404);
  await owner.get(path).expect(200);
  await prisma.project.delete({ where: { id: project.id } });
  expect(await prisma.taskCreation.count({ where: { projectId: project.id } })).toBe(0);
});

it("validates keys and assignees without consuming failed intents and keeps legacy calls compatible", async () => {
  const { owner, project, path } = await seed(); const key = randomUUID();
  const outsider = await actor();
  await owner.post(path).set("Idempotency-Key", "not-a-uuid").send(fields).expect(400);
  await owner.post(path).set("Idempotency-Key", key).send({ ...fields, assigneeId: outsider.user.id }).expect(404);
  expect(await prisma.taskCreation.count({ where: { projectId: project.id } })).toBe(0);
  await owner.post(path).set("Idempotency-Key", key).send(fields).expect(201);
  const first = await owner.post(path).send(fields).expect(201);
  const second = await owner.post(path).send(fields).expect(201);
  expect(first.body.task.id).not.toBe(second.body.task.id);
  expect(await prisma.taskCreation.count({ where: { projectId: project.id } })).toBe(1);
  await owner.post(path).set("Origin", "https://other.example").set("Idempotency-Key", key).send(fields).expect(403);
});
