import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("long names fit, dialogs remain keyboard accessible and reduced motion is respected", async ({ page, baseURL, isMobile }) => {
  const headers = { Origin: baseURL! };
  // Seed this layout fixture so the growing suite does not exhaust registration limits.
  const email = `${randomUUID()}@example.test`;
  const prisma = new PrismaClient();
  try {
    await prisma.user.create({ data: { name: "Interface Tester", email, passwordHash: await bcrypt.hash("browser-test-password", 12) } });
  } finally { await prisma.$disconnect(); }
  expect((await page.request.post("/api/auth/login", {
    headers, data: { email, password: "browser-test-password" },
  })).status()).toBe(200);
  const name = "Workspace".repeat(8);
  const response = await page.request.post("/api/workspaces", { headers, data: { name } });
  expect(response.status()).toBe(201);
  const { workspace } = await response.json();
  const projectResponse = await page.request.post(`/api/workspaces/${workspace.id}/projects`, {
    headers, data: { name: "Interface review", description: "Check spacing, keyboard access and motion." },
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = await projectResponse.json();
  await page.goto(`/app/workspaces/${workspace.id}/projects/${project.id}`);
  await expect(page.getByRole("heading", { name: "Interface review", exact: true })).toBeVisible();
  const searchButton = page.getByRole("button", { name: "Search workspace", exact: true });
  await expect(searchButton).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await searchButton.click();
  const search = page.getByRole("dialog", { name: `Search ${name}` });
  await expect(search).toBeVisible();
  expect(await search.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(search.getByLabel("Search projects and tasks")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).not.toBeVisible();
  await expect(searchButton).toBeFocused();
  await page.getByRole("button", { name: "New task", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "New task", exact: true });
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate(el => getComputedStyle(el).animationName)).toBe("panel-enter");
  await expect.poll(() => panel.evaluate(el => Math.round(el.getBoundingClientRect().width))).toBe(isMobile ? 390 : 480);
  await expect.poll(() => panel.evaluate(el => el.getAnimations().every(animation => animation.playState === "finished"))).toBe(true);
  await page.screenshot({ path: test.info().outputPath("task-panel.png") });
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "New task", exact: true }).click();
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  expect(await panel.getByRole("button", { name: "Close task panel" }).evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0s");
  await page.keyboard.press("Escape");
  await searchButton.click();
  expect(await search.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await page.screenshot({ path: test.info().outputPath("search-long-name.png") });
  await page.keyboard.press("Escape");
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  if (isMobile) await page.keyboard.press("Escape");
  await searchButton.click();
  await page.screenshot({ path: test.info().outputPath("search-dark.png") });
});
