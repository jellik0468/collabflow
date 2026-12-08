import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Page Tester", email: `${randomUUID()}@example.test`, passwordHash: await bcrypt.hash("browser-test-password", 12) } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Navigation studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Route review" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Keep panel focus" } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { workspace, project, task };
  } finally { await prisma.$disconnect(); }
}

test("skip link and route changes focus page content with matching titles and navigation markers", async ({ page, baseURL, isMobile }) => {
  await seed(page, baseURL!);
  await page.goto("/app/settings");
  const settings = page.getByRole("region", { name: "Settings content", exact: true });
  await expect(settings).toBeFocused();
  await expect(page).toHaveTitle("Settings · CollabFlow");
  const skip = page.getByRole("link", { name: "Skip to content", exact: true });
  await expect(skip).not.toBeInViewport();
  // Start a fresh keyboard pass through the document rather than the focused region.
  await page.locator("body").evaluate(body => { body.tabIndex = -1; body.focus(); body.removeAttribute("tabindex"); });
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("skip-link.png") });
  await page.keyboard.press("Enter");
  await expect(settings).toBeFocused();
  await expect(page).toHaveURL(/\/app\/settings$/);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Theme" })).toBeFocused();
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "Projects", exact: true }).click();
  const projects = page.getByRole("region", { name: "Projects content", exact: true });
  await expect(projects).toBeFocused();
  await expect(projects.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await expect(page).toHaveTitle("Projects · CollabFlow");
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("link", { name: "Projects", exact: true })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(settings).toBeFocused();
  await page.goBack();
  await expect(projects).toBeFocused();
  await expect(page).toHaveTitle("Projects · CollabFlow");
});

test("page focus does not interrupt task dialogs, view controls or active forms", async ({ page, baseURL }) => {
  const { workspace, project, task } = await seed(page, baseURL!);
  const path = `/app/workspaces/${workspace.id}/projects/${project.id}`;
  await page.goto(`${path}?task=${task.id}`);
  const panel = page.getByRole("dialog", { name: "Keep panel focus", exact: true });
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeFocused();
  const list = page.getByRole("button", { name: "List", exact: true });
  await list.click();
  await expect(list).toBeFocused();
  await page.getByRole("link", { name: /Keep panel focus/ }).click();
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  const title = panel.getByLabel("Task title");
  await title.fill("Draft stays focused");
  await expect(title).toBeFocused();
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: /Keep panel focus/ })).toBeFocused();
  await page.getByRole("button", { name: "New task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New task", exact: true })).toBeVisible();
  expect(await page.getByRole("dialog").evaluate(el => el.contains(document.activeElement))).toBe(true);
});
