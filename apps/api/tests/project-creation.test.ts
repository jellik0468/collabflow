import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { prisma } from "../src/auth.js";

const users: string[] = [];
const workspaces: string[] = [];
const fields = { name: " Retry-safe studio ", description: " A retained project draft. " };
async function actor() {
  const user = await prisma.user.create({ data: { name: "Project Tester", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
  users.push(user.id);
  const token = randomBytes(32).toString("base64url");
  await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
  const cookie = `collabflow_session=${token}`;
  const client = request.agent(app);
  return { user, post: (path: string) => client.post(path).set("Cookie", cookie), patch: (path: string) => client.patch(path).set("Cookie", cookie) };
}
async function seed(owner?: Awaited<ReturnType<typeof actor>>) {
  owner ??= await actor();
  const workspace = await prisma.workspace.create({ data: { name: "Project creation tests", members: { create: { userId: owner.user.id, role: "OWNER" } } } });
  workspaces.push(workspace.id);
  return { owner, workspace, path: `/api/workspaces/${workspace.id}/projects` };
}
afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: workspaces } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

it("serializes concurrent confirmations into one project and receipt, normalizing key and payload order", async () => {
  const { owner, workspace, path } = await seed(); const key = randomUUID();
  const responses = await Promise.all(Array.from({ length: 8 }, () => owner.post(path).set("Idempotency-Key", key).send(fields)));
  expect(responses.map(response => response.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 201]);
  const ids = new Set(responses.map(response => response.body.project.id));
  expect(ids.size).toBe(1);
  expect(responses[0].body.project.name).toBe("Retry-safe studio");
  expect(await prisma.project.count({ where: { workspaceId: workspace.id } })).toBe(1);
  expect(await prisma.projectCreation.count({ where: { workspaceId: workspace.id } })).toBe(1);
  const replay = await owner.post(path).set("Idempotency-Key", key.toUpperCase()).send({ description: fields.description.trim(), name: fields.name.trim() }).expect(200);
  expect(ids.has(replay.body.project.id)).toBe(true);
  const receipt = await prisma.projectCreation.findFirstOrThrow({ where: { workspaceId: workspace.id } });
  expect(receipt.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(receipt).not.toHaveProperty("description");
});

it("replays current edited or archived metadata without changing timestamps and rejects a revised draft", async () => {
  const { owner, path } = await seed(); const key = randomUUID();
  const original = await owner.post(path).set("Idempotency-Key", key).send(fields).expect(201);
  const id = original.body.project.id;
  await owner.patch(`${path}/${id}`).send({ name: "Current saved name", description: "Edited separately" }).expect(200);
  const before = await prisma.project.findUniqueOrThrow({ where: { id } });
  const replay = await owner.post(path).set("Idempotency-Key", key).send(fields).expect(200);
  expect(replay.body.project).toMatchObject({ id, name: "Current saved name", description: "Edited separately" });
  expect(await prisma.project.findUniqueOrThrow({ where: { id } })).toEqual(before);
  const conflict = await owner.post(path).set("Idempotency-Key", key).send({ ...fields, name: "Revised unsaved draft" }).expect(409);
  expect(conflict.body.savedProjectId).toBe(id);
  await owner.post(`${path}/${id}/archive`).send({}).expect(200);
  const archived = await owner.post(path).set("Idempotency-Key", key).send(fields).expect(200);
  expect(archived.body.project.archivedAt).not.toBeNull();
  expect(await prisma.project.count({ where: { workspaceId: before.workspaceId } })).toBe(1);
});

it("does not recreate a deleted project and cleans receipts with their workspace", async () => {
  const { owner, workspace, path } = await seed(); const key = randomUUID();
  const first = await owner.post(path).set("Idempotency-Key", key).send(fields).expect(201);
  await prisma.project.delete({ where: { id: first.body.project.id } });
  const gone = await owner.post(path).set("Idempotency-Key", key).send(fields).expect(410);
  expect(gone.body.savedProjectId).toBeUndefined();
  expect(await prisma.project.count({ where: { workspaceId: workspace.id } })).toBe(0);
  expect((await prisma.projectCreation.findFirstOrThrow({ where: { workspaceId: workspace.id } })).projectId).toBeNull();
  await owner.post(path).set("Idempotency-Key", randomUUID()).send(fields).expect(201);
  await prisma.workspace.delete({ where: { id: workspace.id } });
  expect(await prisma.projectCreation.count({ where: { workspaceId: workspace.id } })).toBe(0);
});

it("scopes receipts to actor and workspace and checks current owner permission before revealing a saved project", async () => {
  const { owner, workspace, path } = await seed(); const key = randomUUID();
  const otherOwner = await actor(); const outsider = await actor();
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: otherOwner.user.id, role: "OWNER" } });
  const first = await owner.post(path).set("Idempotency-Key", key).send(fields).expect(201);
  const second = await otherOwner.post(path).set("Idempotency-Key", key).send(fields).expect(201);
  expect(first.body.project.id).not.toBe(second.body.project.id);
  const another = await seed(owner);
  await owner.post(another.path).set("Idempotency-Key", key).send(fields).expect(201);
  await outsider.post(path).set("Idempotency-Key", key).send({ ...fields, name: "Changed" }).expect(404, { error: "Workspace or project unavailable." });
  await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: owner.user.id } }, data: { role: "MEMBER" } });
  await owner.post(path).set("Idempotency-Key", key).send(fields).expect(404, { error: "Workspace or project unavailable." });
  await owner.post(path).set("Idempotency-Key", randomUUID()).send(fields).expect(404);
  await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: otherOwner.user.id } } });
  await otherOwner.post(path).set("Idempotency-Key", key).send(fields).expect(404);
  expect(await prisma.projectCreation.count({ where: { workspaceId: workspace.id } })).toBe(2);
});

it("validates failed intents without consuming their keys and preserves legacy keyless calls and write protections", async () => {
  const { owner, workspace, path } = await seed(); const key = randomUUID();
  await owner.post(path).set("Idempotency-Key", "invalid").send(fields).expect(400);
  await owner.post(path).set("Idempotency-Key", key).send({ ...fields, name: " " }).expect(400);
  await owner.post(path).set("Idempotency-Key", key).send({ ...fields, extra: true }).expect(400);
  expect(await prisma.projectCreation.count({ where: { workspaceId: workspace.id } })).toBe(0);
  await owner.post(path).set("Origin", "https://other.example").set("Idempotency-Key", key).send(fields).expect(403);
  await request(app).post(path).set("Idempotency-Key", key).send(fields).expect(401);
  await owner.post(path).set("Idempotency-Key", key).send(fields).expect(201);
  const first = await owner.post(path).send(fields).expect(201);
  const second = await owner.post(path).send(fields).expect(201);
  expect(first.body.project.id).not.toBe(second.body.project.id);
  expect(await prisma.project.count({ where: { workspaceId: workspace.id } })).toBe(3);
  expect(await prisma.projectCreation.count({ where: { workspaceId: workspace.id } })).toBe(1);
});
