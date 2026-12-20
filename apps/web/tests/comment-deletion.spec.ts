import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Conversation Owner", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    const teammate = await prisma.user.create({ data: { name: "Another teammate", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Feedback studio", members: { create: [{ userId: user.id, role: "OWNER" }, { userId: teammate.id, role: "MEMBER" }] } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Client launch" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review conversation" } });
    const comment = await prisma.comment.create({ data: { taskId: task.id, authorId: user.id, body: "A detailed review before the next launch. ".repeat(40) } });
    const otherOwn = await prisma.comment.create({ data: { taskId: task.id, authorId: user.id, body: "Keep this follow-up." } });
    const foreign = await prisma.comment.create({ data: { taskId: task.id, authorId: teammate.id, body: "A teammate's comment stays available." } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { comment, otherOwn, foreign, task, path: `/app/workspaces/${workspace.id}/projects/${project.id}?task=${task.id}`, api: `/api/workspaces/${workspace.id}/projects/${project.id}/tasks/${task.id}/comments` };
  } finally { await prisma.$disconnect(); }
}

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

test("comment deletion recovers failures, preserves drafts and restores meaningful focus", async ({ page, baseURL, isMobile }) => {
  const { path, api, comment, foreign, task } = await seed(page, baseURL!);
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  }
  await page.goto(path);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  const comments = panel.getByRole("region", { name: "Comments", exact: true });
  const row = comments.locator(`[data-comment-id="${comment.id}"]`);
  await expect(comments.locator(`[data-comment-id="${foreign.id}"]`).getByRole("button", { name: "Delete comment", exact: true })).toHaveCount(0);
  const draft = comments.getByRole("textbox", { name: "Add a comment", exact: true });
  await draft.fill("My independent draft is retained.");
  const trigger = row.getByRole("button", { name: "Delete comment", exact: true });
  await trigger.click();
  const confirmation = row.getByRole("region", { name: "Delete this comment?", exact: true });
  const cancel = confirmation.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeFocused();
  await expect(confirmation).toHaveAccessibleDescription(/permanently removes your comment/);
  await expect(confirmation).toHaveCSS("animation-name", "none");
  await cancel.press("Enter");
  await expect(trigger).toBeFocused();
  await expect(trigger).toBeInViewport();
  await trigger.click();
  const failure = gate();
  let writes = 0;
  await page.route(`**${api}/${comment.id}`, async route => {
    if (route.request().method() !== "DELETE") { await route.continue(); return; }
    if (++writes === 1) {
      await failure.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Could not delete this comment. Try again." }) });
    } else await route.continue();
  });
  await confirmation.getByRole("button", { name: "Confirm comment deletion", exact: true }).click();
  const busy = confirmation.getByRole("button", { name: "Deleting…", exact: true });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  await expect(cancel).toBeDisabled();
  await expect(draft).toBeDisabled();
  await expect(confirmation).toHaveAttribute("aria-busy", "true");
  await busy.press("Enter");
  await expect.poll(() => writes).toBe(1);
  failure.release();
  const error = confirmation.getByRole("alert");
  await expect(error).toHaveText("Could not delete this comment. Try again.");
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport();
  await expect(confirmation).toHaveAccessibleDescription(/Could not delete this comment/);
  await expect(draft).toHaveValue("My independent draft is retained.");
  const errorBox = await error.boundingBox();
  const headerBox = await panel.locator(".task-dialog-header").boundingBox();
  expect(errorBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height);
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("comment-delete-error.png") });
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(confirmation.getByRole("alert")).toHaveCount(0);
  await confirmation.getByRole("button", { name: "Confirm comment deletion", exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(comments.getByText("Comment deleted.", { exact: true })).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("My independent draft is retained.");
  expect(writes).toBe(2);
  await page.reload();
  await expect(comments.locator(`[data-comment-id="${comment.id}"]`)).toHaveCount(0);
  await expect(comments.getByText(foreign.body, { exact: true })).toBeVisible();
  const prisma = new PrismaClient();
  try {
    expect(await prisma.comment.count({ where: { id: comment.id } })).toBe(0);
    expect(await prisma.comment.count({ where: { taskId: task.id } })).toBe(2);
  } finally { await prisma.$disconnect(); }
});

test("delete completion does not steal focus from a separate task draft", async ({ page, baseURL }) => {
  const { path, api, comment, task } = await seed(page, baseURL!);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(path);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  const title = panel.getByRole("textbox", { name: "Task title", exact: true });
  const row = panel.locator(`[data-comment-id="${comment.id}"]`);
  await row.getByRole("button", { name: "Delete comment", exact: true }).click();
  const confirmation = row.getByRole("region", { name: "Delete this comment?", exact: true });
  await expect(confirmation).toHaveCSS("animation-name", "backdrop-enter");
  const failed = gate();
  const saved = gate();
  let writes = 0;
  await page.route(`**${api}/${comment.id}`, async route => {
    if (route.request().method() !== "DELETE") { await route.continue(); return; }
    if (++writes === 1) {
      await failed.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Retry this deletion." }) });
    } else { await saved.promise; await route.continue(); }
  });
  await confirmation.getByRole("button", { name: "Confirm comment deletion", exact: true }).click();
  await title.fill("Keep this separate task draft");
  failed.release();
  await expect(confirmation.getByRole("alert")).toHaveText("Retry this deletion.");
  await expect(title).toBeFocused();
  await confirmation.getByRole("button", { name: "Confirm comment deletion", exact: true }).click();
  await title.fill("Continue the separate task draft");
  saved.release();
  await expect(row).toHaveCount(0);
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Continue the separate task draft");
});

test("live removal from another page closes stale confirmation and retains the comment draft", async ({ page, baseURL }) => {
  const { path, comment, otherOwn, task } = await seed(page, baseURL!);
  await page.goto(path);
  await expect(page.getByText("Live updates connected", { exact: true })).toBeVisible();
  const peer = await page.context().newPage();
  await peer.goto(path);
  await expect(peer.getByText("Live updates connected", { exact: true })).toBeVisible();
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  const draft = panel.getByRole("textbox", { name: "Add a comment", exact: true });
  await draft.fill("Retain this across a live update");
  const row = panel.locator(`[data-comment-id="${comment.id}"]`);
  await row.getByRole("button", { name: "Delete comment", exact: true }).click();
  await expect(row.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  const peerRow = peer.locator(`[data-comment-id="${comment.id}"]`);
  await peerRow.getByRole("button", { name: "Delete comment", exact: true }).click();
  await peerRow.getByRole("button", { name: "Confirm comment deletion", exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(panel.getByText("This comment is no longer available.", { exact: true })).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Retain this across a live update");
  const remaining = panel.locator(`[data-comment-id="${otherOwn.id}"]`);
  const trigger = remaining.getByRole("button", { name: "Delete comment", exact: true });
  await trigger.click();
  await remaining.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(trigger).toBeFocused();
  await peer.close();
});

test("an open deletion confirmation waits for an in-flight comment post", async ({ page, baseURL }) => {
  const { path, api, comment, task } = await seed(page, baseURL!);
  await page.goto(path);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  const row = panel.locator(`[data-comment-id="${comment.id}"]`);
  await row.getByRole("button", { name: "Delete comment", exact: true }).click();
  const confirmation = row.getByRole("region", { name: "Delete this comment?", exact: true });
  const draft = panel.getByRole("textbox", { name: "Add a comment", exact: true });
  await draft.fill("New comment before deletion");
  const posting = gate();
  let deletes = 0;
  await page.route(`**${api}`, async route => {
    if (route.request().method() === "POST") await posting.promise;
    await route.continue();
  });
  await page.route(`**${api}/${comment.id}`, async route => {
    if (route.request().method() === "DELETE") deletes++;
    await route.continue();
  });
  await panel.getByRole("button", { name: "Post comment", exact: true }).click();
  const confirm = confirmation.getByRole("button", { name: "Confirm comment deletion", exact: true });
  await expect(confirm).toBeDisabled();
  await expect(confirmation.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
  await confirm.press("Enter");
  expect(deletes).toBe(0);
  posting.release();
  await expect(panel.getByText("New comment before deletion", { exact: true })).toBeVisible();
  await expect(confirm).toBeEnabled();
  await expect(confirm).toBeFocused();
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(row.getByRole("button", { name: "Delete comment", exact: true })).toBeFocused();
});
