import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Keyboard Tester", email: `${randomUUID()}@example.test`, passwordHash: await bcrypt.hash("browser-test-password", 12) } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Keyboard studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Keyboard review" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Check focus restoration" } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { workspace, project, task };
  } finally { await prisma.$disconnect(); }
}

test("mobile navigation contains focus, blocks background shortcuts and adapts to resize", async ({ page, baseURL }) => {
  await seed(page, baseURL!);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/settings");
  const menu = page.getByRole("button", { name: "Open menu", exact: true });
  await menu.click();
  const close = page.getByRole("button", { name: "Close navigation", exact: true });
  await expect(close).toBeFocused();
  await expect(page.getByRole("dialog", { name: "Workspace menu", exact: true })).toBeVisible();
  expect(await page.locator("main").evaluate(el => el.inert)).toBe(true);
  await page.setViewportSize({ width: 390, height: 360 });
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeFocused();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await expect(close).toBeInViewport();
  // Resizing can leave an already-focused footer control below the viewport.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("Shift+Tab");
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await expect(signOut).toBeFocused();
  await expect(signOut).toBeInViewport();
  await page.setViewportSize({ width: 390, height: 240 });
  await expect(signOut).toBeFocused();
  await expect(signOut).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("keyboard-short-menu.png") });
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await expect(close).toBeInViewport();
  await page.keyboard.press("Control+k");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await close.click();
  await expect(menu).toBeFocused();
  expect(await page.locator("main").evaluate(el => el.inert)).toBe(false);
  await menu.click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole("button", { name: "Close menu", exact: true }).click();
  await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Projects content", exact: true })).toBeFocused();
  await menu.click();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByRole("dialog", { name: "Workspace menu", exact: true })).toHaveCount(0);
  expect(await page.locator("main").evaluate(el => el.inert)).toBe(false);
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
  await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Workspace", exact: true })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await menu.click();
  await page.screenshot({ path: test.info().outputPath("keyboard-menu.png") });
});

test("task panel returns focus to its opener or a visible fallback after deletion", async ({ page, baseURL }) => {
  const { workspace, project, task } = await seed(page, baseURL!);
  const path = `/app/workspaces/${workspace.id}/projects/${project.id}`;
  await page.goto(path);
  const link = page.getByRole("link", { name: /Check focus restoration/ });
  await link.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(link).toBeFocused();
  const create = page.getByRole("button", { name: "New task", exact: true });
  await create.click();
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  await expect(create).toBeFocused();
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 240 });
  await page.goto(`${path}?task=${task.id}`);
  await page.getByRole("button", { name: "Delete task", exact: true }).click();
  await page.getByRole("button", { name: "Confirm delete", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeFocused();
  await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeInViewport();
  await expect(page.getByText("No tasks in this project yet.", { exact: true })).toBeVisible();
});
