import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, origin: string, count: number) {
  const prisma = new PrismaClient();
  const email = `${randomUUID()}@example.test`;
  try {
    const user = await prisma.user.create({ data: { name: "Notification Tester", email, passwordHash: await bcrypt.hash("browser-test-password", 12) } });
    const workspace = await prisma.workspace.create({ data: { name: "Notification studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Project".repeat(14) } });
    const tasks = Array.from({ length: count }, (_, i) => ({ id: randomUUID(), projectId: project.id, assigneeId: user.id, title: `${"NotificationTask".repeat(7)}${i}` }));
    if (tasks.length) {
      await prisma.task.createMany({ data: tasks });
      await prisma.notification.createMany({ data: tasks.map(task => ({ userId: user.id, taskId: task.id, kind: "TASK_ASSIGNED" })) });
    }
  } finally { await prisma.$disconnect(); }
  expect((await page.request.post("/api/auth/login", { headers: { Origin: origin }, data: { email, password: "browser-test-password" } })).status()).toBe(200);
  await page.emulateMedia({ reducedMotion: "reduce" });
}

test("large unread counts fit and read/refresh failures preserve the inbox", async ({ page, baseURL, isMobile }) => {
  await signIn(page, baseURL!, 105);
  if (isMobile) await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/app/notifications");
  const bell = page.getByRole("link", { name: "Notifications, 105 unread", exact: true });
  await expect(bell).toBeInViewport();
  await expect(bell.locator("span")).toHaveText("99+");
  const badgeBox = await bell.locator("span").boundingBox();
  const bellBox = await bell.boundingBox();
  const avatarBox = await page.locator(".top-avatar").boundingBox();
  expect(badgeBox!.x + badgeBox!.width).toBeLessThanOrEqual(bellBox!.x + bellBox!.width);
  expect(badgeBox!.x + badgeBox!.width).toBeLessThanOrEqual(avatarBox!.x);
  const rows = page.locator(".notification-list > li");
  await expect(rows).toHaveCount(50);
  expect(await rows.first().evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("notification-inbox.png") });
  let writes = 0;
  let finishRead: () => void = () => {};
  const readGate = new Promise<void>(resolve => { finishRead = resolve; });
  await page.route("**/api/notifications/*/read", async route => {
    if (++writes === 1) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else { await readGate; await route.continue(); }
  });
  await rows.first().getByRole("button", { name: "Mark as read", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Could not mark the notification as read.");
  await expect(page.getByText("105 unread", { exact: true })).toBeVisible();
  await rows.first().getByRole("button", { name: "Mark as read", exact: true }).click();
  await expect(rows.first().getByRole("button", { name: "Marking as read…", exact: true })).toBeDisabled();
  finishRead();
  await expect(page.getByText("104 unread", { exact: true })).toBeVisible();
  await expect(rows.first().getByText("Read", { exact: true })).toBeVisible();
  let failRefresh = true;
  await page.route("**/api/notifications", async route => {
    if (failRefresh) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else await route.continue();
  });
  await page.getByRole("button", { name: "Refresh notifications", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Could not load notifications.");
  await expect(page.getByText("Showing notifications from the last successful update.")).toBeVisible();
  await expect(rows).toHaveCount(50);
  failRefresh = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("104 unread", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("104 unread", { exact: true })).toBeVisible();
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  if (isMobile) await page.keyboard.press("Escape");
  await page.screenshot({ path: test.info().outputPath("notification-inbox-dark.png") });
  await rows.first().getByRole("link").click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("an initial inbox failure retries into the genuine empty state", async ({ page, baseURL }) => {
  await signIn(page, baseURL!, 0);
  let fail = true;
  await page.route("**/api/notifications", async route => {
    if (fail) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else await route.continue();
  });
  await page.goto("/app/notifications");
  await expect(page.getByRole("alert")).toHaveText("Could not load notifications.");
  await expect(page.getByText("No notifications yet.", { exact: true })).toHaveCount(0);
  fail = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're all caught up" })).toBeVisible();
  await expect(page.getByText("0 unread", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("notification-empty.png") });
});
