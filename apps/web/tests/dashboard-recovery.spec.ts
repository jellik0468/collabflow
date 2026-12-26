import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { seedSession } from "./fixtures/session";

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

async function seed(page: Page, origin: string, mobile: boolean) {
  const user = await seedSession(page, origin, "Dashboard Reviewer");
  const prisma = new PrismaClient();
  try {
    const workspace = await prisma.workspace.create({ data: { name: "Dashboard".repeat(8), members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Release planning" } });
    const tasks = ["TODO", "IN_PROGRESS", "DONE"].map((status, index) => ({ id: randomUUID(), projectId: project.id, assigneeId: user.id, title: `Review release ${index + 1}`, status: status as "TODO" | "IN_PROGRESS" | "DONE", createdAt: new Date(Date.UTC(2026, 0, 1) + index * 1000) }));
    await prisma.task.createMany({ data: tasks });
    await page.addInitScript(({ userId, workspaceId, mobile }) => {
      const key = `collabflow-workspace:${userId}`;
      if (!localStorage.getItem(key)) localStorage.setItem(key, workspaceId);
      if (mobile) localStorage.setItem("collabflow-theme", "dark");
    }, { userId: user.id, workspaceId: workspace.id, mobile });
    if (mobile) await page.setViewportSize({ width: 320, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { user, workspace, project, tasks, api: `**/api/workspaces/${workspace.id}/dashboard` };
  } finally { await prisma.$disconnect(); }
}

test("dashboard retains its loaded summary after a refresh failure", async ({ page, baseURL, isMobile }) => {
  const { api } = await seed(page, baseURL!, isMobile);
  await page.goto("/app");
  const total = page.getByRole("region", { name: "Total tasks", exact: true });
  await expect(total.getByText("3", { exact: true })).toBeVisible();
  await page.route(api, route => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await page.getByRole("button", { name: "Refresh dashboard", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("dashboard-refresh-error.png"), fullPage: true });
  await expect(total.getByText("3", { exact: true })).toBeVisible();
});

test("refresh is guarded and retry updates real counts without losing keyboard focus", async ({ page, baseURL, isMobile }) => {
  const { api, workspace, tasks } = await seed(page, baseURL!, isMobile);
  await page.goto("/app");
  const total = page.getByRole("region", { name: "Total tasks", exact: true });
  await expect(total.getByText("3", { exact: true })).toBeVisible();
  const first = gate(); const retry = gate(); let requests = 0;
  await page.route(api, async route => {
    requests++;
    if (requests === 1) { await first.promise; await route.fulfill({ status: 503, body: "{}" }); }
    else { await retry.promise; await route.continue(); }
  });
  await page.getByRole("button", { name: "Refresh dashboard", exact: true }).click();
  const pending = page.getByRole("button", { name: "Refreshing…", exact: true });
  await expect(pending).toBeFocused();
  await expect(pending).toHaveAttribute("aria-disabled", "true");
  await pending.press("Enter");
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
  expect(requests).toBe(1);
  await expect(total.getByText("3", { exact: true })).toBeVisible();
  first.release();
  await expect(page.getByRole("alert")).toBeFocused();
  const prisma = new PrismaClient();
  try { await prisma.task.update({ where: { id: tasks[0].id }, data: { status: "DONE" } }); }
  finally { await prisma.$disconnect(); }
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(pending).toBeFocused();
  retry.release();
  await expect(page.getByRole("heading", { name: workspace.name, exact: true })).toBeFocused();
  await expect(page.getByRole("region", { name: "Completed", exact: true }).getByText("2", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("background recovery preserves moved focus and access denial removes cached content", async ({ page, baseURL, isMobile }) => {
  const { api } = await seed(page, baseURL!, isMobile);
  await page.goto("/app");
  const task = page.getByRole("link", { name: /Review release 1/ });
  await expect(task).toBeVisible();
  const held = gate(); let mode: "failure" | "success" | "denied" = "failure";
  await page.route(api, async route => {
    if (mode === "failure") { await held.promise; await route.fulfill({ status: 503, body: "{}" }); }
    else if (mode === "denied") await route.fulfill({ status: 404, body: "{}" });
    else await route.continue();
  });
  await page.getByRole("button", { name: "Refresh dashboard", exact: true }).click();
  await task.focus(); held.release();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(task).toBeFocused();
  mode = "success";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(task).toBeFocused();
  mode = "denied";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("heading", { name: "Dashboard unavailable" })).toBeVisible();
  await expect(task).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Total tasks", exact: true })).toHaveCount(0);
});

test("My tasks retries an initial failure into a real empty state", async ({ page, baseURL, isMobile }) => {
  const { api, project } = await seed(page, baseURL!, isMobile);
  const prisma = new PrismaClient();
  try { await prisma.task.updateMany({ where: { projectId: project.id }, data: { status: "DONE" } }); }
  finally { await prisma.$disconnect(); }
  await page.addInitScript(() => document.addEventListener("click", event => {
    if (event.target instanceof HTMLButtonElement && event.target.closest(".dashboard-state")) document.documentElement.dataset.dashboardRetry = "yes";
  }, true));
  const held = gate();
  await page.route(api, async route => {
    if (await page.evaluate(() => document.documentElement.dataset.dashboardRetry === "yes")) { await held.promise; await route.continue(); }
    else await route.fulfill({ status: 503, body: "{}" });
  });
  await page.goto("/app/my-tasks");
  await expect(page.getByRole("heading", { name: "My tasks unavailable" })).toBeVisible();
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retrying dashboard…" })).toBeFocused();
  await expect(page.getByRole("status")).toHaveText("Loading your workspace dashboard…");
  held.release();
  await expect(page.getByRole("heading", { name: "My tasks", exact: true })).toBeFocused();
  await expect(page.getByRole("heading", { name: "No open tasks assigned to you." })).toBeVisible();
  await expect(page.getByRole("region", { name: "Total tasks", exact: true })).toHaveCount(0);
});

test("switching workspace aborts the old refresh and persists the new selection", async ({ page, baseURL, isMobile }) => {
  const { api, user, workspace } = await seed(page, baseURL!, isMobile);
  const prisma = new PrismaClient();
  let next: { id: string; name: string };
  try {
    next = await prisma.workspace.create({ data: { name: "Next workspace", members: { create: { userId: user.id, role: "OWNER" } }, projects: { create: { name: "Next project", tasks: { create: { title: "Finished next task", status: "DONE" } } } } } });
  } finally { await prisma.$disconnect(); }
  await page.goto("/app");
  const total = page.getByRole("region", { name: "Total tasks", exact: true });
  await expect(total.getByText("3", { exact: true })).toBeVisible();
  const old = gate(); const captured = gate(); const finished = gate(); const fresh = gate();
  await page.route(api, async route => {
    const response = await route.fetch(); captured.release();
    await old.promise;
    try { await route.fulfill({ response }); } finally { finished.release(); }
  });
  await page.route(`**/api/workspaces/${next!.id}/dashboard`, async route => { await fresh.promise; await route.continue(); });
  await page.getByRole("button", { name: "Refresh dashboard", exact: true }).click();
  await captured.promise;
  const aborted = page.waitForEvent("requestfailed", request => request.url().includes(`/workspaces/${workspace.id}/dashboard`));
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("combobox", { name: "Workspace", exact: true }).selectOption(next!.id);
  if (isMobile) await page.getByRole("button", { name: "Close menu", exact: true }).click();
  await aborted;
  await expect(page.getByRole("region", { name: "Workspace dashboard", exact: true })).toHaveAttribute("aria-busy", "true");
  await expect(total).toHaveCount(0);
  fresh.release();
  await expect(page.getByRole("heading", { name: next!.name, exact: true })).toBeVisible();
  await expect(total.getByText("1", { exact: true })).toBeVisible();
  old.release(); await finished.promise;
  await expect(total.getByText("1", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: next!.name, exact: true })).toBeVisible();
  await expect(total.getByText("1", { exact: true })).toBeVisible();
});
