import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import { seedSession } from "./fixtures/session";

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

async function seed(page: Page, origin: string, mobile: boolean) {
  const user = await seedSession(page, origin, "Search Reviewer");
  const prisma = new PrismaClient();
  try {
    const workspace = await prisma.workspace.create({ data: { name: "Product studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Launch planning" } });
    await prisma.task.create({ data: { projectId: project.id, title: "Release checklist" } });
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { path: `/app/workspaces/${workspace.id}/search`, api: `**/api/workspaces/${workspace.id}/search?*` };
  } finally { await prisma.$disconnect(); }
}

test("search retries keep keyboard focus, link failures and prevent duplicate requests", async ({ page, baseURL, isMobile }) => {
  const { path, api } = await seed(page, baseURL!, isMobile);
  const failedRetry = gate();
  const successfulRetry = gate();
  let requests = 0;
  // StrictMode may restart the initial GET; count explicit retries after failure.
  let initial = true;
  await page.route(api, async route => {
    const attempt = initial ? 0 : ++requests;
    if (attempt === 1) await failedRetry.promise;
    if (attempt === 2) await successfulRetry.promise;
    if (attempt < 2) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else await route.continue();
  });
  await page.goto(`${path}?q=launch`);
  const form = page.getByRole("search");
  const error = page.getByRole("alert");
  const input = form.getByRole("searchbox", { name: "Search projects and tasks", exact: true });
  await expect(error).toHaveText("Could not search this workspace.");
  await expect(form).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
  await expect(input).not.toHaveAttribute("aria-invalid", "true");
  await page.screenshot({ path: test.info().outputPath("search-request-error.png"), fullPage: true });
  initial = false;
  await page.getByRole("button", { name: "Try again", exact: true }).focus();
  await page.keyboard.press("Enter");
  const retry = page.getByRole("button", { name: "Retrying…", exact: true });
  await expect(retry).toBeFocused();
  await expect(retry).toBeDisabled();
  await expect(form).toHaveAttribute("aria-busy", "true");
  await expect(form.getByRole("button", { name: "Searching…", exact: true })).toBeDisabled();
  await expect(input).toBeEnabled();
  await retry.press("Enter");
  await expect.poll(() => requests).toBe(1);
  await page.screenshot({ path: test.info().outputPath("search-retrying.png"), fullPage: true });
  failedRetry.release();
  await expect(error).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(retry).toBeFocused();
  await expect.poll(() => requests).toBe(2);
  successfulRetry.release();
  await expect(page.getByRole("status")).toHaveText("Results for “launch” · Showing 1 project and 0 tasks.");
  await expect(page.getByRole("status")).toBeFocused();
  await expect(page.getByRole("region", { name: "Project search results", exact: true }).getByRole("link")).toHaveText("Launch planning");
  expect(requests).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a new query replaces pending work without stale results or duplicate refreshes", async ({ page, baseURL, isMobile }) => {
  const { path, api } = await seed(page, baseURL!, isMobile);
  const old = gate();
  const oldResponses: Promise<void>[] = [];
  const refresh = gate();
  const requests: string[] = [];
  await page.route(api, async route => {
    const query = new URL(route.request().url()).searchParams.get("q")!;
    requests.push(query);
    if (query === "launch") {
      const response = (async () => {
        await old.promise;
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ projects: [{ id: "stale", name: "Stale launch result", description: "" }], tasks: [], moreProjects: false, moreTasks: false }) });
      })();
      oldResponses.push(response);
      await response;
    } else {
      if (requests.filter(value => value === query).length === 2) await refresh.promise;
      await route.continue();
    }
  });
  await page.goto(`${path}?q=launch`);
  const form = page.getByRole("search");
  const input = form.getByRole("searchbox", { name: "Search projects and tasks", exact: true });
  await expect(form.getByRole("button", { name: "Searching…", exact: true })).toBeDisabled();
  await input.fill("checklist");
  await expect(form.getByRole("button", { name: "Search", exact: true })).toBeEnabled();
  const aborted = page.waitForEvent("requestfailed", request => new URL(request.url()).searchParams.get("q") === "launch");
  await input.press("Enter");
  await aborted;
  await expect(page.getByRole("status")).toHaveText("Results for “checklist” · Showing 0 projects and 1 task.");
  old.release();
  await Promise.all(oldResponses);
  await expect(page.getByRole("status")).toHaveText("Results for “checklist” · Showing 0 projects and 1 task.");
  await expect(page.getByText("Stale launch result", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Task search results", exact: true }).getByRole("link")).toHaveText(/Release checklist/);
  await input.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Searching for “checklist”…");
  await input.press("Enter");
  await expect.poll(() => requests.filter(query => query === "checklist")).toEqual(["checklist", "checklist"]);
  refresh.release();
  await expect(page.getByRole("status")).toHaveText("Results for “checklist” · Showing 0 projects and 1 task.");
  await expect(input).toBeFocused();
  expect(requests.filter(query => query === "checklist")).toHaveLength(2);
  expect(new URL(page.url()).searchParams.get("q")).toBe("checklist");
});

test("retry completion preserves an active query draft and result fades respect reduced motion", async ({ page, baseURL, isMobile }) => {
  const { path, api } = await seed(page, baseURL!, isMobile);
  const response = gate();
  let requests = 0;
  // StrictMode may restart the initial GET; count explicit retries after failure.
  let initial = true;
  await page.route(api, async route => {
    if (initial) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else { if (++requests === 1) await response.promise; await route.continue(); }
  });
  await page.goto(`${path}?q=no-matches`);
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  initial = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retrying…", exact: true })).toBeFocused();
  const input = page.getByRole("searchbox", { name: "Search projects and tasks", exact: true });
  await input.fill("My next search draft");
  response.release();
  await expect(page.getByRole("heading", { name: "No matching work", exact: true })).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("My next search draft");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await input.fill("launch");
  await input.press("Enter");
  const results = page.locator(".search-results-grid");
  await expect(results).toBeVisible();
  expect(await results.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await results.evaluate(el => getComputedStyle(el).animationName)).toBe("content-enter");
  expect(await results.evaluate(el => parseFloat(getComputedStyle(el).animationDuration))).toBeLessThanOrEqual(.25);
  await page.screenshot({ path: test.info().outputPath("search-refined-results.png"), fullPage: true });
});
