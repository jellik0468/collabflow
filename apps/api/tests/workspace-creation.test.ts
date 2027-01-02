import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { prisma } from "../src/auth.js";

const users: string[] = [];
const workspaces: string[] = [];
async function actor() {
  const user = await prisma.user.create({ data: { name: "Workspace Tester", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
  users.push(user.id);
  const token = randomBytes(32).toString("base64url");
  await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
  return { user, post: () => request(app).post("/api/workspaces").set("Cookie", `collabflow_session=${token}`) };
}
async function create(owner: Awaited<ReturnType<typeof actor>>, key = randomUUID()) {
  const response = await owner.post().set("Idempotency-Key", key).send({ name: "Saved studio" }).expect(201);
  workspaces.push(response.body.workspace.id);
  return { key, id: response.body.workspace.id as string };
}
afterAll(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: workspaces } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

it("serializes eight concurrent confirmations into one workspace, owner membership and receipt", async () => {
  const owner = await actor(); const key = randomUUID();
  const responses = await Promise.all(Array.from({ length: 8 }, () => owner.post().set("Idempotency-Key", key).send({ name: "  Saved studio  " })));
  expect(responses.map(r => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 201]);
  const id = responses[0].body.workspace.id; workspaces.push(id);
  expect(new Set(responses.map(r => r.body.workspace.id)).size).toBe(1);
  expect(await prisma.workspaceMember.count({ where: { userId: owner.user.id, role: "OWNER" } })).toBe(1);
  expect(await prisma.workspaceCreation.count({ where: { userId: owner.user.id } })).toBe(1);
  await owner.post().set("Idempotency-Key", key.toUpperCase()).send({ name: "Saved studio" }).expect(200, { workspace: { id, name: "Saved studio", role: "OWNER" } });
  expect((await prisma.workspaceCreation.findFirstOrThrow({ where: { userId: owner.user.id } })).fingerprint).toMatch(/^[a-f0-9]{64}$/);
});

it("replays current renamed metadata without mutating it and rejects changed creation intent", async () => {
  const owner = await actor(); const { key, id } = await create(owner);
  await prisma.workspace.update({ where: { id }, data: { name: "Renamed separately" } });
  const before = await prisma.workspace.findUniqueOrThrow({ where: { id } });
  await owner.post().set("Idempotency-Key", key).send({ name: "Saved studio" }).expect(200, { workspace: { id, name: "Renamed separately", role: "OWNER" } });
  const conflict = await owner.post().set("Idempotency-Key", key).send({ name: "Changed draft" }).expect(409);
  expect(conflict.body.savedWorkspaceId).toBe(id);
  expect(await prisma.workspace.findUniqueOrThrow({ where: { id } })).toEqual(before);
  expect(await prisma.workspaceMember.count({ where: { userId: owner.user.id } })).toBe(1);
});

it("retains a deletion tombstone, permits a distinct intent and cascades receipts with their user", async () => {
  const owner = await actor(); const { key, id } = await create(owner);
  await prisma.workspace.delete({ where: { id } });
  const gone = await owner.post().set("Idempotency-Key", key).send({ name: "Saved studio" }).expect(410);
  expect(gone.body.savedWorkspaceId).toBeUndefined();
  expect((await prisma.workspaceCreation.findFirstOrThrow({ where: { userId: owner.user.id } })).workspaceId).toBeNull();
  await create(owner);
  expect(await prisma.workspaceCreation.count({ where: { userId: owner.user.id } })).toBe(2);
  await prisma.user.delete({ where: { id: owner.user.id } });
  expect(await prisma.workspaceCreation.count({ where: { userId: owner.user.id } })).toBe(0);
});

it("scopes keys to actors and rechecks current ownership before revealing results or conflicts", async () => {
  const owner = await actor(); const other = await actor(); const { key, id } = await create(owner);
  const second = await create(other, key); expect(second.id).not.toBe(id);
  await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: id, userId: owner.user.id } }, data: { role: "MEMBER" } });
  await owner.post().set("Idempotency-Key", key).send({ name: "Changed draft" }).expect(404, { error: "Workspace unavailable." });
  await owner.post().set("Idempotency-Key", key).send({ name: "Saved studio" }).expect(404, { error: "Workspace unavailable." });
  await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: id, userId: owner.user.id } } });
  await owner.post().set("Idempotency-Key", key).send({ name: "Saved studio" }).expect(404);
  expect(await prisma.workspaceCreation.count({ where: { userId: owner.user.id } })).toBe(1);
});

it("does not consume invalid intents and retains authenticated, CSRF-protected keyless compatibility", async () => {
  const owner = await actor(); const key = randomUUID();
  await owner.post().set("Idempotency-Key", "invalid").send({ name: "Saved studio" }).expect(400);
  await owner.post().set("Idempotency-Key", key).send({ name: " " }).expect(400);
  await owner.post().set("Idempotency-Key", key).send({ name: "Studio", extra: true }).expect(400);
  await owner.post().set("Idempotency-Key", key).set("Origin", "https://other.example").send({ name: "Saved studio" }).expect(403);
  await request(app).post("/api/workspaces").set("Idempotency-Key", key).send({ name: "Saved studio" }).expect(401);
  expect(await prisma.workspaceCreation.count({ where: { userId: owner.user.id } })).toBe(0);
  await create(owner, key);
  for (let i = 0; i < 2; i++) { const r = await owner.post().send({ name: "Saved studio" }).expect(201); workspaces.push(r.body.workspace.id); }
  expect(await prisma.workspaceMember.count({ where: { userId: owner.user.id } })).toBe(3);
  expect(await prisma.workspaceCreation.count({ where: { userId: owner.user.id } })).toBe(1);
});
