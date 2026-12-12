import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Search Tester", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Search studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Launch "+"Planning".repeat(11) } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Launch "+"Checklist".repeat(12) } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { project, task, path: `/app/workspaces/${workspace.id}/search`, api: `**/api/workspaces/${workspace.id}/search?*` };
  } finally { await prisma.$disconnect(); }
}

test("search retries failures, shows loading and refreshes when the same query is submitted", async ({ page, baseURL }) => {
  const { path, api } = await seed(page, baseURL!);
  let fail = true;
  let gated = true;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(api, async route => {
    if (fail) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else { if (gated) await gate; await route.continue(); }
  });
  await page.goto(`${path}?q=launch`);
  await expect(page.getByRole("heading", { name: "Search unavailable", exact: true })).toBeVisible();
  const input = page.getByRole("searchbox", { name: "Search projects and tasks", exact: true });
  await expect(input).toHaveValue("launch");
  fail = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Searching for “launch”…");
  release();
  gated = false;
  const projects = page.getByRole("region", { name: "Project search results", exact: true });
  await expect(projects.getByRole("link")).toHaveCount(1);
  await expect(page.getByRole("status")).toHaveText("Results for “launch” · Showing 1 project and 1 task.");
  fail = true;
  await input.press("Enter");
  await expect(page.getByRole("heading", { name: "Search unavailable", exact: true })).toBeVisible();
  fail = false;
  await input.press("Enter");
  await expect(projects.getByRole("link")).toHaveCount(1);
  await expect(input).toBeFocused();
});

test("search validates whitespace, presents empty guidance and fits long real results", async ({ page, baseURL, isMobile }) => {
  const { path } = await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Find your next task", exact: true })).toBeVisible();
  const input = page.getByRole("searchbox", { name: "Search projects and tasks", exact: true });
  await input.fill("   ");
  await input.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Enter between 2 and 100 characters to search.");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toBeFocused();
  await input.fill("launch");
  await input.press("Enter");
  await expect(page.getByRole("region", { name: "Task search results", exact: true }).getByRole("link")).toHaveCount(1);
  await expect(input).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath("search-results.png"), fullPage: true });
  let releaseEmpty = () => {};
  const emptyGate = new Promise<void>(resolve => { releaseEmpty = resolve; });
  await page.route("**/search?q=no-matching-work", async route => { await emptyGate; await route.continue(); });
  await input.fill("no-matching-work");
  await input.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Searching for “no-matching-work”…");
  await expect(page.getByRole("region", { name: "Task search results", exact: true })).toHaveCount(0);
  releaseEmpty();
  await expect(page.getByRole("heading", { name: "No matching work", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Task search results", exact: true })).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("No results for “no-matching-work”.");
  await page.screenshot({ path: test.info().outputPath("search-empty.png"), fullPage: true });
});

test("keyboard search opens a shared task panel and browser back restores the query", async ({ page, baseURL }) => {
  const { path, task } = await seed(page, baseURL!);
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "Search workspace", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search Search studio", exact: true });
  const search = dialog.getByRole("searchbox", { name: "Search projects and tasks", exact: true });
  await expect(search).toBeFocused();
  await search.fill("launch");
  await search.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${path}?q=launch`);
  const result = page.getByRole("region", { name: "Task search results", exact: true }).getByRole("link");
  await result.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`task=${task.id}`));
  expect(await panel.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(`${baseURL}${path}?q=launch`);
  await expect(page.getByRole("searchbox", { name: "Search projects and tasks", exact: true })).toHaveValue("launch");
  await expect(page.getByRole("region", { name: "Search content", exact: true })).toBeFocused();
});
