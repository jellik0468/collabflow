import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("fast drag events persist without waiting for a React render", async ({ page, baseURL }) => {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  let path = "";
  try {
    const user = await prisma.user.create({ data: { name: "Board Tester", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Board studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Drag review" } });
    await prisma.task.create({ data: { projectId: project.id, title: "Fast handoff", status: "DONE" } });
    path = `/app/workspaces/${workspace.id}/projects/${project.id}`;
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: baseURL!, httpOnly: true, sameSite: "Lax" }]);
  } finally { await prisma.$disconnect(); }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(path);
  const done = page.getByRole("region", { name: "Done column", exact: true });
  await expect(done.getByRole("link", { name: /Fast handoff/ })).toBeVisible();
  const accepted = await page.evaluate(() => {
    const source = document.querySelector<HTMLElement>('[aria-label="Done column"] a[draggable="true"]')!;
    const target = document.querySelector<HTMLElement>('[aria-label="To do column"]')!;
    const dataTransfer = new DataTransfer();
    source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
    const accepted = !target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer }));
    const acceptedAfterEnd = !target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
    return { accepted, acceptedAfterEnd };
  });
  expect(accepted.accepted).toBe(true);
  expect(accepted.acceptedAfterEnd).toBe(false);
  const todo = page.getByRole("region", { name: "To do column", exact: true });
  await expect(todo.getByRole("link", { name: /Fast handoff/ })).toBeVisible();
  await page.reload();
  await expect(todo.getByRole("link", { name: /Fast handoff/ })).toBeVisible();
});
