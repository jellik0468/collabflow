import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { seedSession } from "./fixtures/session";

async function seed(page: Page, origin: string, mobile: boolean, count = 4, archived = false) {
  const user = await seedSession(page, origin, "Alexandra".repeat(8));
  const prisma = new PrismaClient();
  try {
    const workspace = await prisma.workspace.create({ data: { name: "Overview studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Project".repeat(14), archivedAt: archived ? new Date() : null } });
    const tasks = Array.from({ length: count }, (_, index) => ({ id: randomUUID(), projectId: project.id, title: index === 0 ? "LongTaskTitle".repeat(9) : `Release task ${index + 1}`, status: index === 2 ? "DONE" as const : index === 1 ? "IN_PROGRESS" as const : "TODO" as const, assigneeId: index === 0 ? user.id : null, createdAt: new Date(Date.UTC(2026, 0, 1) + index * 1000) }));
    if (count) await prisma.task.createMany({ data: tasks });
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { user, tasks, path: `/app/workspaces/${workspace.id}/projects/${project.id}`, api: `**/api/workspaces/${workspace.id}/projects/${project.id}/tasks` };
  } finally { await prisma.$disconnect(); }
}

test("overview presents actual task counts and fits long project details", async ({ page, baseURL, isMobile }) => {
  const { path, tasks, user } = await seed(page, baseURL!, isMobile);
  await page.goto(`${path}?view=overview`);
  const overview = page.getByRole("region", { name: "Project overview", exact: true });
  for (const [label, count] of [["Total tasks", 4], ["To do", 2], ["In progress", 1], ["Done", 1]] as const) {
    await expect(overview.getByRole("region", { name: label, exact: true }).getByText(String(count), { exact: true })).toBeVisible();
  }
  await expect(overview.getByRole("progressbar", { name: "Project completion", exact: true })).toHaveAttribute("value", "1");
  await expect(overview.getByRole("progressbar", { name: "Project completion", exact: true })).toHaveAttribute("max", "4");
  const progress = overview.getByRole("progressbar", { name: "Project completion", exact: true });
  await expect(progress).toHaveAttribute("aria-valuetext", "25% complete");
  await expect(progress).toHaveAccessibleDescription("1 of 4 tasks completed");
  const preview = overview.getByRole("region", { name: "Task summary", exact: true });
  await expect(preview.getByRole("link")).toHaveCount(3);
  await expect(preview.getByText(`To do · ${user.name}`, { exact: true })).toBeVisible();
  expect(await overview.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await overview.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await overview.evaluate(el => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: test.info().outputPath("overview-summary.png") });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await overview.evaluate(el => getComputedStyle(el).animationName)).toBe("content-enter");
  expect(await overview.evaluate(el => parseFloat(getComputedStyle(el).animationDuration))).toBeLessThanOrEqual(.25);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const link = preview.getByRole("link", { name: new RegExp(tasks[0].title) });
  await link.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: tasks[0].title, exact: true });
  await expect(panel).toBeVisible();
  expect(new URL(page.url()).searchParams.get("view")).toBe("overview");
  expect(new URL(page.url()).searchParams.get("task")).toBe(tasks[0].id);
  await page.keyboard.press("Escape");
  await expect(link).toBeFocused();
  await page.keyboard.press("Enter");
  const shared = page.url();
  await page.reload();
  await expect(page).toHaveURL(shared);
  await expect(panel).toBeVisible();
  if (isMobile) expect(Math.round((await panel.boundingBox())!.width)).toBe(320);
  else expect((await panel.boundingBox())!.x).toBeGreaterThan(0);
  await panel.getByRole("button", { name: "Close task panel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Overview", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("an empty overview creates a real task and shows an honest completed state", async ({ page, baseURL, isMobile }) => {
  const { path } = await seed(page, baseURL!, isMobile, 0);
  await page.goto(`${path}?view=overview`);
  const overview = page.getByRole("region", { name: "Project overview", exact: true });
  const progress = overview.getByRole("progressbar", { name: "Project completion", exact: true });
  await expect(overview.getByRole("heading", { name: "Ready for the first task", exact: true })).toBeVisible();
  await expect(progress).toHaveAttribute("value", "0");
  await expect(progress).toHaveAttribute("max", "1");
  await expect(progress).toHaveAttribute("aria-valuetext", "No tasks yet");
  await expect(overview.getByText("0% complete", { exact: true })).toHaveCount(0);
  await overview.getByRole("button", { name: "Create first task", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "New task", exact: true });
  await expect(panel).toBeVisible();
  expect(new URL(page.url()).searchParams.get("view")).toBe("overview");
  await panel.getByRole("textbox", { name: "Task title", exact: true }).fill("First overview task");
  await panel.getByRole("combobox", { name: "Status", exact: true }).selectOption("DONE");
  const [created] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/tasks")),
    panel.getByRole("button", { name: "Create task", exact: true }).click(),
  ]);
  expect(created.status()).toBe(201);
  const savedPanel = page.getByRole("dialog", { name: "First overview task", exact: true });
  await expect(savedPanel).toBeVisible();
  await savedPanel.getByRole("button", { name: "Close task panel", exact: true }).click();
  await expect(overview.getByRole("heading", { name: "All tasks complete", exact: true })).toBeVisible();
  await expect(overview.getByText("100% complete", { exact: true })).toBeVisible();
  await expect(progress).toHaveAttribute("value", "1");
  await expect(progress).toHaveAccessibleDescription("1 of 1 task completed");
  await expect(overview.getByRole("button", { name: "Create first task", exact: true })).toHaveCount(0);
  await overview.evaluate(el => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: test.info().outputPath("overview-complete.png") });
  await overview.getByRole("button", { name: "View task list", exact: true }).click();
  await expect(page.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".task-list-view").getByRole("link", { name: /First overview task/ })).toBeVisible();
  const prisma = new PrismaClient();
  try {
    const tasks = await prisma.task.findMany({ where: { projectId: path.split("/").at(-1) } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ title: "First overview task", status: "DONE" });
  } finally { await prisma.$disconnect(); }
});

test("overview waits for real data, retains failed summaries and receives live task updates", async ({ page, baseURL, isMobile }) => {
  const { path, api, tasks } = await seed(page, baseURL!, isMobile);
  let mode: "initial" | "ready" | "fail" = "initial";
  // Socket subscription can trigger an automatic refresh before the manual
  // retry. Only gate requests once the user has actually clicked its control.
  await page.addInitScript(() => {
    document.addEventListener("click", event => {
      if (event.target instanceof HTMLButtonElement && event.target.closest(".project-load-state")) {
        document.documentElement.dataset.overviewRetry = "requested";
      }
    }, true);
  });
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(api, async route => {
    const manualRetry = mode === "initial" && await page.evaluate(() => document.documentElement.dataset.overviewRetry === "requested");
    if (mode === "fail" || (mode === "initial" && !manualRetry)) {
      await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    } else { if (mode === "initial") await held; await route.continue(); }
  });
  await page.goto(`${path}?view=overview`);
  const taskSection = page.getByRole("region", { name: "Project tasks", exact: true });
  await expect(taskSection.getByRole("heading", { name: "Tasks unavailable", exact: true })).toBeVisible();
  const overview = page.getByRole("region", { name: "Project overview", exact: true });
  await expect(overview).toHaveCount(0);
  await expect(page.getByText("Ready for the first task", { exact: true })).toHaveCount(0);
  await taskSection.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(taskSection.getByRole("status")).toHaveText("Loading tasks…");
  await expect(overview).toHaveCount(0);
  mode = "ready";
  release();
  await expect(overview.getByRole("region", { name: "Total tasks", exact: true }).getByText("4", { exact: true })).toBeVisible();
  await expect(taskSection.getByText("Live updates connected", { exact: true })).toBeVisible();
  mode = "fail";
  await taskSection.getByRole("button", { name: "Refresh tasks", exact: true }).click();
  await expect(taskSection.getByRole("alert")).toHaveText("Could not refresh tasks.");
  await expect(overview.getByText("Showing the last loaded task summary.", { exact: true })).toBeVisible();
  await expect(overview).toHaveAttribute("aria-busy", "false");
  await expect(overview.getByText("25% complete", { exact: true })).toBeVisible();
  const viewList = overview.getByRole("button", { name: "View task list", exact: true });
  await viewList.focus();
  mode = "ready";
  const response = await page.request.patch(`${path.replace("/app/", "/api/")}/tasks/${tasks[0].id}/status`, {
    headers: { Origin: baseURL! }, data: { status: "DONE" },
  });
  expect(response.status()).toBe(200);
  await expect(overview.getByText("50% complete", { exact: true })).toBeVisible();
  await expect(overview.getByRole("region", { name: "Done", exact: true }).getByText("2", { exact: true })).toBeVisible();
  await expect(overview.getByRole("progressbar", { name: "Project completion", exact: true })).toHaveAccessibleDescription("2 of 4 tasks completed");
  await expect(taskSection.getByRole("alert")).toHaveCount(0);
  await expect(viewList).toBeFocused();
  await expect(overview.getByRole("link", { name: new RegExp(tasks[0].title) })).toHaveCount(0);
});

test("archived overview previews remain read-only and empty archives offer no create action", async ({ page, baseURL, isMobile }) => {
  const { path, tasks } = await seed(page, baseURL!, isMobile, 6, true);
  await page.goto(`${path}?view=overview&newTask=1`);
  const overview = page.getByRole("region", { name: "Project overview", exact: true });
  await expect(overview.getByText("This project is archived. Tasks are read-only.", { exact: true })).toBeVisible();
  await expect(overview.getByText("Showing the first 3 of 5 open tasks.", { exact: true })).toBeVisible();
  await expect(overview.getByRole("link")).toHaveCount(3);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New task", exact: true })).toHaveCount(0);
  await overview.getByRole("link", { name: new RegExp(tasks[0].title) }).click();
  const panel = page.getByRole("dialog", { name: tasks[0].title, exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "Edit task", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Delete task", exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "Close task panel", exact: true }).click();
  await overview.getByRole("button", { name: "View task list", exact: true }).click();
  await expect(page.locator(".task-list-view > li")).toHaveCount(6);
  await expect(page.getByRole("combobox", { name: /^Status for/ })).toHaveCount(0);
  const empty = await seed(page, baseURL!, isMobile, 0, true);
  await page.goto(`${empty.path}?view=overview`);
  await expect(overview.getByText("This archived project has no tasks to review.", { exact: true })).toBeVisible();
  await expect(overview.getByRole("button", { name: "Create first task", exact: true })).toHaveCount(0);
  await expect(overview.getByRole("progressbar", { name: "Project completion", exact: true })).toHaveAttribute("aria-valuetext", "No tasks yet");
});
