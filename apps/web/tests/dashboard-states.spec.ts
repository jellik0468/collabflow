import { seedSession } from "./fixtures/session";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const accountName = "Alexandra".repeat(8);
test.beforeEach(async ({ page, baseURL }) => {
  const email = `${randomUUID()}.${"portfolio".repeat(3)}@example.test`;
  await seedSession(page, baseURL!, accountName, email);
  const headers = { Origin: baseURL! };
  expect((await page.request.post("/api/workspaces", { headers, data: { name: "Product studio" } })).status()).toBe(201);
});

test("account controls fit long details and dashboard empty states lead to projects", async ({ page, isMobile }) => {
  await page.goto("/app");
  await expect(page.getByRole("heading", { name: "Product studio", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Assigned tasks" }).getByRole("heading", { name: "No open tasks assigned to you." })).toBeVisible();
  await expect(page.getByRole("region", { name: "Total tasks", exact: true }).getByText("0", { exact: true })).toBeVisible();
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await expect.poll(() => page.locator(".sidebar").evaluate(el => Math.round(el.getBoundingClientRect().left))).toBe(0);
  const account = page.locator(".sidebar-account");
  await expect(account.getByText(accountName, { exact: true })).toHaveAttribute("title", accountName);
  expect(await account.locator("small").evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await page.locator(".sidebar").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Toggle dark mode" })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("account-and-dashboard.png") });
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  if (isMobile) await page.keyboard.press("Escape");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({ path: test.info().outputPath("empty-dashboard-dark.png"), fullPage: true });
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("link", { name: "Account settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await expect(page.locator("main").getByText(accountName, { exact: true })).toBeVisible();
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Product studio", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Browse projects", exact: true }).click();
  await expect(page.getByRole("button", { name: "New project", exact: true })).toBeVisible();
  await page.goto("/app");
  await page.getByRole("link", { name: "Open projects", exact: true }).click();
  await expect(page.getByRole("button", { name: "New project", exact: true })).toBeVisible();
});

test("dashboard shows a loading state while a failed request is retried", async ({ page }) => {
  await page.addInitScript(() => document.addEventListener("click", event => {
    if (event.target instanceof HTMLButtonElement && event.target.closest(".dashboard-state")) document.documentElement.dataset.dashboardRetry = "yes";
  }, true));
  let release: () => void = () => {};
  const resume = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/workspaces/*/dashboard", async route => {
    if (!(await page.evaluate(() => document.documentElement.dataset.dashboardRetry === "yes"))) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Temporarily unavailable" }) });
    else { await resume; await route.continue(); }
  });
  await page.goto("/app");
  await expect(page.getByRole("heading", { name: "Dashboard unavailable", exact: true })).toBeVisible();
  await expect.poll(() => page.locator(".dashboard-state").evaluate(el => el.getAnimations().every(animation => animation.playState === "finished"))).toBe(true);
  await page.screenshot({ path: test.info().outputPath("dashboard-error.png") });
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Loading your workspace dashboard…");
  await expect(page.getByRole("region", { name: "Workspace dashboard", exact: true })).toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("alert")).toHaveCount(0);
  release();
  await expect(page.getByRole("heading", { name: "Product studio", exact: true })).toBeVisible();
});
