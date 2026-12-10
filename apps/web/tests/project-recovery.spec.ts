import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Project Tester", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Recovery studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Client launch" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review launch" } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { project, task, path: `/app/workspaces/${workspace.id}/projects`, api: `**/api/workspaces/${workspace.id}/projects` };
  } finally { await prisma.$disconnect(); }
}

test("initial project failures retry through a loading state into the collection", async ({ page, baseURL }) => {
  const { path, api } = await seed(page, baseURL!);
  let fail = true;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(api, async route => {
    if (fail) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else { await gate; await route.continue(); }
  });
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Projects unavailable" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText("Could not load projects.");
  await page.screenshot({ path: test.info().outputPath("projects-unavailable.png") });
  fail = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Loading projects…");
  await expect(page.getByRole("region", { name: "Projects", exact: true })).toHaveAttribute("aria-busy", "true");
  release();
  await expect(page.getByRole("link", { name: "Client launch", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("refresh failures preserve project and task drafts while retry keeps focus and saves correctly", async ({ page, baseURL, isMobile }) => {
  const { path, api, project } = await seed(page, baseURL!);
  await page.goto(`${path}/${project.id}`);
  await expect(page.getByRole("button", { name: "Refresh projects", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Edit project", exact: true }).click();
  await page.getByLabel("Project name", { exact: true }).fill("Launch draft retained");
  await page.getByRole("button", { name: "New task", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New task", exact: true });
  await dialog.getByLabel("Task title", { exact: true }).fill("Task draft retained");
  let fail = true;
  await page.route(api, async route => {
    if (route.request().method() === "GET" && fail) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else await route.continue();
  });
  // Reconnection/visibility refreshes can happen while a task panel is open.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator(".project-refresh [role=alert]")).toHaveText("Could not refresh projects.");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Task title", { exact: true })).toHaveValue("Task draft retained");
  await expect(dialog.getByLabel("Task title", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Project name", { exact: true })).toHaveValue("Launch draft retained");
  if (isMobile) {
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("button", { name: "Toggle dark mode" }).click();
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath("project-draft-recovery.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  fail = false;
  await page.unroute(api);
  let retryRequests = 0;
  await page.route(api, async route => { retryRequests++; await gate; await route.continue(); });
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await retry.click();
  const refreshing = page.getByRole("button", { name: "Refreshing…", exact: true });
  await expect(refreshing).toBeDisabled();
  await refreshing.press("Enter");
  await expect.poll(() => retryRequests).toBe(1);
  await expect(page.getByLabel("Project name", { exact: true })).toHaveValue("Launch draft retained");
  release();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Refresh projects", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Launch draft retained", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Launch draft retained", exact: true })).toBeVisible();
});

test("automatic recovery clears stale errors and denied workspace access clears cached projects", async ({ page, baseURL }) => {
  const { path, api, project } = await seed(page, baseURL!);
  await page.goto(`${path}/${project.id}`);
  await expect(page.getByRole("button", { name: "Refresh projects", exact: true })).toBeEnabled();
  let status = 503;
  await page.route(api, async route => {
    if (status) await route.fulfill({ status, contentType: "application/json", body: "{}" });
    else await route.continue();
  });
  await page.getByRole("button", { name: "Refresh projects", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Could not refresh projects.");
  status = 0;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Client launch", exact: true })).toBeVisible();
  status = 403;
  await page.getByRole("button", { name: "Refresh projects", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects unavailable" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Client launch", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit project", exact: true })).toHaveCount(0);
});
