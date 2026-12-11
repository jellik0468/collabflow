import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Task Tester", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Recovery studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Client launch" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review launch" } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { project, task, path: `/app/workspaces/${workspace.id}/projects/${project.id}`, api: `**/api/workspaces/${workspace.id}/projects/${project.id}/tasks` };
  } finally { await prisma.$disconnect(); }
}

test("initial task failures retry through a loading state into the board", async ({ page, baseURL }) => {
  const { path, api } = await seed(page, baseURL!);
  let fail = true;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(api, async route => {
    if (fail) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else { await gate; await route.continue(); }
  });
  // Isolate the manual initial retry from reconnect-triggered refreshes.
  await page.route("**/socket.io/**", route => route.abort());
  await page.goto(path);
  const tasks = page.getByRole("region", { name: "Project tasks", exact: true });
  await expect(tasks.getByRole("heading", { name: "Tasks unavailable", exact: true })).toBeVisible();
  fail = false;
  await tasks.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(tasks.getByRole("status")).toHaveText("Loading tasks…");
  await expect(tasks).toHaveAttribute("aria-busy", "true");
  release();
  await expect(page.getByLabel("Kanban board")).toBeVisible();
  await expect(tasks.getByRole("alert")).toHaveCount(0);
});

test("new task drafts survive failed refreshes and retry stays reachable inside the panel", async ({ page, baseURL, isMobile }) => {
  const { path, api } = await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  await page.goto(`${path}?newTask=1`);
  const panel = page.getByRole("dialog", { name: "New task", exact: true });
  const title = panel.getByLabel("Task title", { exact: true });
  await title.fill("Creation draft preserved");
  let fail = true;
  await page.route(api, async route => {
    if (route.request().method() === "GET" && fail) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else await route.continue();
  });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(panel.getByRole("alert")).toHaveText("Could not refresh tasks.");
  await expect(title).toHaveValue("Creation draft preserved");
  await expect(title).toBeFocused();
  await panel.locator(".task-dialog-body").evaluate(el => { el.scrollTop = 0; });
  await page.screenshot({ path: test.info().outputPath("task-panel-recovery.png") });
  let release = () => {};
  let reads = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  fail = false;
  await page.unroute(api);
  await page.route(api, async route => {
    if (route.request().method() === "GET") { reads++; await gate; }
    await route.continue();
  });
  await panel.getByRole("button", { name: "Try again", exact: true }).click();
  const refreshing = panel.getByRole("button", { name: "Refreshing…", exact: true });
  await expect(refreshing).toBeDisabled();
  await refreshing.press("Enter");
  await expect.poll(() => reads).toBe(1);
  release();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Refresh tasks", exact: true })).toBeFocused();
  await expect(title).toHaveValue("Creation draft preserved");
  await panel.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Creation draft preserved", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Creation draft preserved", exact: true })).toBeVisible();
});

test("automatic task recovery retains edit and comment drafts while access denial clears the panel", async ({ page, baseURL }) => {
  const { path, api, task } = await seed(page, baseURL!);
  await page.goto(`${path}?task=${task.id}`);
  const panel = page.getByRole("dialog", { name: "Review launch", exact: true });
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  const title = panel.getByLabel("Task title", { exact: true });
  await title.fill("Edit draft preserved");
  const comment = panel.getByRole("textbox", { name: "Add a comment", exact: true });
  await comment.fill("Comment draft preserved");
  let status = 503;
  await page.route(api, async route => {
    if (status) await route.fulfill({ status, contentType: "application/json", body: "{}" });
    else await route.continue();
  });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(panel.getByRole("alert")).toHaveText("Could not refresh tasks.");
  await expect(title).toHaveValue("Edit draft preserved");
  await expect(comment).toHaveValue("Comment draft preserved");
  await expect(comment).toBeFocused();
  status = 0;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Refresh tasks", exact: true })).toBeEnabled();
  await expect(title).toHaveValue("Edit draft preserved");
  await expect(comment).toHaveValue("Comment draft preserved");
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Edit draft preserved", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Edit draft preserved", exact: true }).getByRole("textbox", { name: "Add a comment", exact: true })).toHaveValue("Comment draft preserved");
  status = 403;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Tasks unavailable", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tasks unavailable", exact: true })).toBeFocused();
  await expect(page.getByRole("link", { name: /Edit draft preserved/ })).toHaveCount(0);
});
