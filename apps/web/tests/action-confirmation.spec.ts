import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Studio Owner", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Design studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Client launch" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review launch", description: "Context for the launch review. ".repeat(60) } });
    await prisma.comment.create({ data: { taskId: task.id, authorId: user.id, body: "A comment to remove with the task." } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { task, project, path: `/app/workspaces/${workspace.id}/projects/${project.id}`, api: `/api/workspaces/${workspace.id}/projects/${project.id}` };
  } finally { await prisma.$disconnect(); }
}

async function failFirst(page: Page, endpoint: string, method: string) {
  let writes = 0;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== method) { await route.continue(); return; }
    if (++writes === 1) {
      await gate;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Temporarily unavailable. Try again." }) });
    } else await route.continue();
  });
  return { release: () => release(), count: () => writes };
}

test("project archive focuses cancel, recovers failures and persists read-only data", async ({ page, baseURL, isMobile }) => {
  const { path, api, project, task } = await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  await page.goto(path);
  const trigger = page.getByRole("button", { name: "Archive project", exact: true });
  await trigger.click();
  const confirm = page.getByRole("region", { name: "Confirm project archive", exact: true });
  const cancel = confirm.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeFocused();
  await expect(confirm).toHaveAccessibleDescription(/tasks and comments will remain available to read/);
  await cancel.press("Enter");
  await expect(trigger).toBeFocused();
  await trigger.click();
  const failure = await failFirst(page, `${api}/archive`, "POST");
  await confirm.getByRole("button", { name: "Confirm archive", exact: true }).click();
  const busy = confirm.getByRole("button", { name: "Archiving…", exact: true });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  await expect(confirm).toHaveAttribute("aria-busy", "true");
  await busy.press("Enter");
  await expect.poll(failure.count).toBe(1);
  failure.release();
  const error = confirm.getByRole("alert");
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport();
  await expect(confirm).toHaveAttribute("aria-busy", "false");
  await expect(confirm).toHaveAccessibleDescription(/Temporarily unavailable/);
  await expect(confirm).toHaveCSS("animation-name", "none");
  await page.screenshot({ path: test.info().outputPath("archive-error.png"), fullPage: true });
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await confirm.getByRole("button", { name: "Confirm archive", exact: true }).click();
  await expect(page.getByText("Project archived.", { exact: true })).toBeVisible();
  expect(failure.count()).toBe(2);
  await page.goto(path);
  await expect(page.getByText("Archived project", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit project", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: /Review launch/ }).click();
  await expect(page.getByText("A comment to remove with the task.", { exact: true })).toBeVisible();
  const prisma = new PrismaClient();
  try {
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).archivedAt).not.toBeNull();
    expect(await prisma.task.count({ where: { id: task.id } })).toBe(1);
  } finally { await prisma.$disconnect(); }
});

test("task deletion restores cancel focus, blocks duplicates and retries without losing the task", async ({ page, baseURL, isMobile }) => {
  const { path, api, task } = await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  await page.goto(`${path}?task=${task.id}`);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  const trigger = panel.getByRole("button", { name: "Delete task", exact: true });
  await trigger.click();
  const confirm = panel.getByRole("region", { name: "Delete this task?", exact: true });
  const cancel = confirm.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeFocused();
  await expect(confirm).toHaveAccessibleDescription(/permanently removes the task and its comments/);
  await cancel.click();
  await expect(trigger).toBeFocused();
  await expect(trigger).toBeInViewport();
  await trigger.click();
  const failure = await failFirst(page, `${api}/tasks/${task.id}`, "DELETE");
  await confirm.getByRole("button", { name: "Confirm delete", exact: true }).click();
  const busy = confirm.getByRole("button", { name: "Deleting…", exact: true });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  await busy.press("Enter");
  await expect.poll(failure.count).toBe(1);
  failure.release();
  const error = confirm.getByRole("alert");
  await expect(error).toBeFocused();
  const errorBox = await error.boundingBox();
  const headerBox = await panel.locator(".task-dialog-header").boundingBox();
  expect(errorBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height);
  await expect(panel.getByRole("heading", { name: task.title, exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("delete-error.png") });
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await confirm.getByRole("button", { name: "Confirm delete", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeFocused();
  await page.reload();
  await expect(page.getByText("No tasks in this project yet.", { exact: true })).toBeVisible();
  const prisma = new PrismaClient();
  try {
    expect(await prisma.task.count({ where: { id: task.id } })).toBe(0);
    expect(await prisma.comment.count({ where: { taskId: task.id } })).toBe(0);
  } finally { await prisma.$disconnect(); }
});

test("confirmation motion is restrained and failed deletion does not interrupt a comment draft", async ({ page, baseURL }) => {
  const { path, api, task } = await seed(page, baseURL!);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${path}?task=${task.id}`);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  await panel.getByRole("button", { name: "Delete task", exact: true }).click();
  const confirm = panel.getByRole("region", { name: "Delete this task?", exact: true });
  await expect(confirm).toHaveCSS("animation-name", "backdrop-enter");
  const failure = await failFirst(page, `${api}/tasks/${task.id}`, "DELETE");
  await confirm.getByRole("button", { name: "Confirm delete", exact: true }).click();
  const comment = panel.getByRole("textbox", { name: "Add a comment", exact: true });
  await comment.fill("Independent draft stays focused");
  failure.release();
  await expect(confirm.getByRole("alert")).toBeVisible();
  await expect(comment).toBeFocused();
  await expect(comment).toHaveValue("Independent draft stays focused");
  await expect(confirm.getByRole("button", { name: "Confirm delete", exact: true })).toBeEnabled();
});
