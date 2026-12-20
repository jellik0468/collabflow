import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Review Writer", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Review studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Client launch" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review launch" } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { task, path: `/app/workspaces/${workspace.id}/projects/${project.id}?task=${task.id}`, api: `/api/workspaces/${workspace.id}/projects/${project.id}/tasks/${task.id}/comments` };
  } finally { await prisma.$disconnect(); }
}

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

test("composer validates, retains failed drafts and posts exactly once with keyboard recovery", async ({ page, baseURL, isMobile }) => {
  const { path, api, task } = await seed(page, baseURL!);
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  }
  await page.goto(path);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  const form = panel.locator(".comment-form");
  const draft = form.getByRole("textbox", { name: "Add a comment", exact: true });
  const submit = form.getByRole("button", { name: "Post comment", exact: true });
  const failure = gate();
  let writes = 0;
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    if (++writes === 1) {
      await failure.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Comment service unavailable. Try again." }) });
    } else await route.continue();
  });
  await submit.click();
  await expect(draft).toBeFocused();
  expect(await draft.evaluate(el => (el as HTMLTextAreaElement).validity.valueMissing)).toBe(true);
  await draft.fill("   ");
  await submit.click();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveAttribute("aria-invalid", "true");
  await expect(draft).toHaveAccessibleDescription(/Enter a comment\./);
  await expect(form.getByRole("alert")).toHaveText("Enter a comment.");
  expect(writes).toBe(0);
  await draft.fill("x".repeat(2000));
  await expect(form.getByText(/2,000 \/ 2,000 characters/)).toBeVisible();
  await expect(form.getByRole("alert")).toHaveCount(0);
  await expect(draft).not.toHaveAttribute("aria-invalid", "true");
  const body = "A retained review draft.\n\nPlain text <script> stays text.";
  await draft.fill(body);
  await submit.click();
  const busy = form.getByRole("button", { name: "Posting…", exact: true });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  await expect(form).toHaveAttribute("aria-busy", "true");
  await expect(draft).toBeDisabled();
  await busy.press("Enter");
  await expect.poll(() => writes).toBe(1);
  failure.release();
  const error = form.getByRole("alert");
  await expect(error).toHaveText("Comment service unavailable. Try again.");
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport();
  await expect(form).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
  await expect(draft).toHaveValue(body);
  await expect(draft).not.toHaveAttribute("aria-invalid", "true");
  const errorBox = await error.boundingBox();
  const headerBox = await panel.locator(".task-dialog-header").boundingBox();
  expect(errorBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height);
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("composer-error.png") });
  await page.keyboard.press("Tab");
  await expect(draft).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(submit).toBeFocused();
  await submit.press("Enter");
  await expect(panel.getByText("Comment added.", { exact: true })).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("");
  await expect(form.getByRole("alert")).toHaveCount(0);
  expect(writes).toBe(2);
  await page.reload();
  await expect(panel.getByText(body, { exact: true })).toBeVisible();
  const prisma = new PrismaClient();
  try {
    const comments = await prisma.comment.findMany({ where: { taskId: task.id } });
    expect(comments.map(comment => comment.body)).toEqual([body]);
  } finally { await prisma.$disconnect(); }
});

test("posting errors and success preserve the focus and values of a separate task edit", async ({ page, baseURL }) => {
  const { path, api, task } = await seed(page, baseURL!);
  await page.goto(path);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  const title = panel.getByRole("textbox", { name: "Task title", exact: true });
  const form = panel.locator(".comment-form");
  const draft = form.getByRole("textbox", { name: "Add a comment", exact: true });
  await draft.fill("Review posted alongside an independent edit.");
  const failed = gate();
  const saved = gate();
  let writes = 0;
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    if (++writes === 1) {
      await failed.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Retry this comment." }) });
    } else { await saved.promise; await route.continue(); }
  });
  await form.getByRole("button", { name: "Post comment", exact: true }).click();
  await title.fill("Keep this task draft focused");
  failed.release();
  await expect(form.getByRole("alert")).toHaveText("Retry this comment.");
  await expect(title).toBeFocused();
  await expect(draft).toHaveValue("Review posted alongside an independent edit.");
  await form.getByRole("button", { name: "Post comment", exact: true }).click();
  await title.fill("Continue editing the task");
  saved.release();
  await expect(panel.getByText("Comment added.", { exact: true })).toBeVisible();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Continue editing the task");
  await expect(draft).toHaveValue("");
});
