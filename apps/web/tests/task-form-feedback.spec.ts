import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Form Tester", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Form studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Client launch" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review launch" } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { project, task, path: `/app/workspaces/${workspace.id}/projects/${project.id}`, api: `**/api/workspaces/${workspace.id}/projects/${project.id}/tasks` };
  } finally { await prisma.$disconnect(); }
}

test("failed task creation retains drafts, focuses feedback and blocks duplicate submits", async ({ page, baseURL, isMobile }) => {
  const { path, api } = await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  await page.goto(`${path}?newTask=1`);
  const panel = page.getByRole("dialog", { name: "New task", exact: true });
  const title = panel.getByRole("textbox", { name: "Task title", exact: true });
  await title.fill("Retained creation draft");
  await panel.getByRole("textbox", { name: "Description", exact: true }).fill("Description survives a failed request.");
  let writes = 0;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(api, async route => {
    if (route.request().method() === "POST" && ++writes === 1) {
      await gate;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Task service is temporarily unavailable. Try again." }) });
    } else await route.continue();
  });
  await panel.getByRole("button", { name: "Create task", exact: true }).click();
  const saving = panel.getByRole("button", { name: "Saving…", exact: true });
  await expect(saving).toBeDisabled();
  await expect(saving).toBeFocused();
  await expect(panel.locator(".task-form")).toHaveAttribute("aria-busy", "true");
  await saving.press("Enter");
  await expect.poll(() => writes).toBe(1);
  release();
  const error = panel.getByRole("alert");
  await expect(error).toHaveText("Task service is temporarily unavailable. Try again.");
  await expect(error).toBeFocused();
  await expect(title).toHaveValue("Retained creation draft");
  await expect(panel.getByRole("textbox", { name: "Description", exact: true })).toHaveValue("Description survives a failed request.");
  await expect(panel.locator(".task-form")).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
  await expect(panel.locator(".task-form")).toHaveAttribute("aria-busy", "false");
  const errorBox = await error.boundingBox();
  const headerBox = await panel.locator(".task-dialog-header").boundingBox();
  expect(errorBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height);
  await page.screenshot({ path: test.info().outputPath("task-save-error.png") });
  await page.keyboard.press("Tab");
  await expect(title).toBeFocused();
  await panel.getByRole("button", { name: "Retry creation", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Retained creation draft", exact: true })).toBeVisible();
  expect(writes).toBe(2);
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Retained creation draft", exact: true })).toBeVisible();
});

test("whitespace validation identifies and focuses the title, while cancel returns to edit", async ({ page, baseURL }) => {
  const { path, task } = await seed(page, baseURL!);
  await page.goto(`${path}?task=${task.id}`);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  const title = panel.getByRole("textbox", { name: "Task title", exact: true });
  await expect(title).toBeFocused();
  await title.fill("   ");
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveText("Enter a task title.");
  await expect(title).toBeFocused();
  await expect(title).toHaveAttribute("aria-invalid", "true");
  await expect(title).toHaveAccessibleDescription("Enter a task title.");
  await title.fill("Unsaved draft");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(title).not.toHaveAttribute("aria-invalid", "true");
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Edit task", exact: true })).toBeFocused();
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  await expect(title).toHaveValue(task.title);
});

test("real concurrent edits focus the conflict message and a fresh edit saves with clear feedback", async ({ page, baseURL }) => {
  const { path, api, task } = await seed(page, baseURL!);
  await page.goto(`${path}?task=${task.id}`);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  const title = panel.getByRole("textbox", { name: "Task title", exact: true });
  await title.fill("My retained edit");
  const endpoint = api.replace("**", "");
  expect((await page.request.patch(`${endpoint}/${task.id}/status`, { headers: { Origin: baseURL! }, data: { status: "IN_PROGRESS" } })).status()).toBe(200);
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveText(/This task changed while you were editing/);
  await expect(panel.getByRole("alert")).toBeFocused();
  await expect(title).toHaveValue("My retained edit");
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Edit task", exact: true })).toBeFocused();
  await expect(panel.getByText("In progress", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  await title.fill("My retained edit");
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  const savedPanel = page.getByRole("dialog", { name: "My retained edit", exact: true });
  await expect(savedPanel.getByText("Task saved.", { exact: true })).toBeVisible();
  await expect(savedPanel.getByRole("button", { name: "Edit task", exact: true })).toBeFocused();
  await page.reload();
  await expect(savedPanel).toBeVisible();
});

test("save completion does not steal focus from a separate comment draft", async ({ page, baseURL }) => {
  const { path, api, task } = await seed(page, baseURL!);
  await page.goto(`${path}?task=${task.id}`);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  await panel.getByRole("textbox", { name: "Task title", exact: true }).fill("Editing alongside comments");
  const comment = page.getByRole("textbox", { name: "Add a comment", exact: true });
  let releaseFailure = () => {};
  let releaseSuccess = () => {};
  const failureGate = new Promise<void>(resolve => { releaseFailure = resolve; });
  const successGate = new Promise<void>(resolve => { releaseSuccess = resolve; });
  let writes = 0;
  await page.route(`${api}/${task.id}`, async route => {
    if (route.request().method() !== "PATCH") { await route.continue(); return; }
    if (++writes === 1) { await failureGate; await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Retry this save." }) }); }
    else { await successGate; await route.continue(); }
  });
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await comment.fill("Independent comment draft");
  releaseFailure();
  await expect(panel.getByRole("alert")).toHaveText("Retry this save.");
  await expect(comment).toBeFocused();
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await comment.fill("Independent comment draft continues");
  releaseSuccess();
  const saved = page.getByRole("dialog", { name: "Editing alongside comments", exact: true });
  await expect(saved.getByText("Task saved.", { exact: true })).toBeVisible();
  await expect(comment).toBeFocused();
  await expect(comment).toHaveValue("Independent comment draft continues");
});
