import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { seedSession } from "./fixtures/session";

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

async function seed(page: Page, origin: string, count: number, mobile: boolean) {
  const user = await seedSession(page, origin, "Inbox Reviewer");
  const prisma = new PrismaClient();
  try {
    const workspace = await prisma.workspace.create({ data: { name: "Product studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Release planning" } });
    const tasks = Array.from({ length: count }, (_, index) => ({ id: randomUUID(), projectId: project.id, assigneeId: user.id, title: `Review release ${String(index + 1).padStart(3, "0")}` }));
    const notices = tasks.map((task, index) => ({ id: randomUUID(), userId: user.id, taskId: task.id, kind: "TASK_ASSIGNED" as const, createdAt: new Date(Date.UTC(2026, 0, 1) + index * 1000) }));
    if (count) {
      await prisma.task.createMany({ data: tasks });
      await prisma.notification.createMany({ data: notices });
    }
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { user, notices };
  } finally { await prisma.$disconnect(); }
}

test("initial inbox retry retains its action, blocks duplicate refreshes and focuses the empty result", async ({ page, baseURL, isMobile }) => {
  await seed(page, baseURL!, 0, isMobile);
  let fail = true;
  let reads = 0;
  const response = gate();
  await page.route("**/api/notifications", async route => {
    reads++;
    if (fail) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else { await response.promise; await route.continue(); }
  });
  await page.goto("/app/notifications");
  const inbox = page.getByRole("region", { name: "Notifications", exact: true });
  const error = inbox.getByRole("alert");
  await expect(error).toHaveText("Could not load notifications.");
  fail = false;
  const before = reads;
  await inbox.getByRole("button", { name: "Try again", exact: true }).click();
  const retry = inbox.getByRole("button", { name: "Retrying notifications…", exact: true });
  await expect(retry).toBeFocused();
  await expect(retry).toBeDisabled();
  await expect(retry).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
  await expect(inbox.getByRole("status")).toHaveText("Loading notifications…");
  await retry.press("Enter");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => reads).toBe(before + 1);
  await page.screenshot({ path: test.info().outputPath("inbox-retrying.png"), fullPage: true });
  response.release();
  await expect(inbox.getByRole("heading", { name: "You're all caught up", exact: true })).toBeVisible();
  await expect(inbox.getByRole("heading", { name: "Notifications", exact: true })).toBeFocused();
  await expect(error).toHaveCount(0);
  await expect(inbox.getByRole("status")).toHaveText("0 unread");
  expect(reads).toBe(before + 1);
});

test("older-page retries keep loaded rows, retry the same cursor and focus newly loaded notifications", async ({ page, baseURL, isMobile }) => {
  const { notices } = await seed(page, baseURL!, 105, isMobile);
  await page.goto("/app/notifications");
  const inbox = page.getByRole("region", { name: "Notifications", exact: true });
  const rows = inbox.locator("[data-notification-id]");
  await expect(rows).toHaveCount(50);
  const cursors: string[] = [];
  const failed = gate();
  const retry = gate();
  await page.route("**/api/notifications?before=*", async route => {
    cursors.push(new URL(route.request().url()).searchParams.get("before")!);
    if (cursors.length === 1 || cursors.length === 4) {
      if (cursors.length === 1) await failed.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    } else { if (cursors.length === 2) await retry.promise; await route.continue(); }
  });
  await inbox.getByRole("button", { name: "Load older notifications", exact: true }).click();
  const busy = inbox.getByRole("button", { name: "Loading older notifications…", exact: true });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  await expect(inbox.locator(".notification-list")).toHaveAttribute("aria-busy", "true");
  await busy.press("Enter");
  await expect.poll(() => cursors.length).toBe(1);
  failed.release();
  await expect(inbox.getByRole("alert")).toBeFocused();
  await expect(rows).toHaveCount(50);
  await expect(inbox.getByText("Showing notifications from the last successful update.", { exact: true })).toBeVisible();
  await inbox.getByRole("button", { name: "Load older notifications", exact: true }).click();
  await expect(busy).toBeFocused();
  await expect.poll(() => cursors.length).toBe(2);
  expect(cursors[1]).toBe(cursors[0]);
  retry.release();
  await expect(rows).toHaveCount(100);
  await expect(inbox.locator(`[data-notification-id="${notices[54].id}"]`)).toBeFocused();
  expect(cursors).toHaveLength(2);
  await inbox.getByRole("button", { name: "Load older notifications", exact: true }).click();
  await expect(inbox.getByRole("alert")).toBeFocused();
  await expect(rows).toHaveCount(100);
  await inbox.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(rows).toHaveCount(105);
  expect(cursors).toHaveLength(6);
  expect(cursors[4]).toBe(cursors[0]);
  expect(cursors[5]).toBe(cursors[3]);
  await expect(inbox.locator(`[data-notification-id="${notices[4].id}"]`)).toBeFocused();
  await expect(inbox.getByRole("button", { name: "Load older notifications", exact: true })).toHaveCount(0);
  expect(new Set(await rows.evaluateAll(elements => elements.map(el => (el as HTMLElement).dataset.notificationId))).size).toBe(105);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("inbox-older-focus.png") });
  expect(await inbox.locator(".notification-list").evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await inbox.locator(".notification-list").evaluate(el => getComputedStyle(el).animationName)).toBe("content-enter");
});

test("read failures remain linked across refreshes and acknowledged writes survive failed reloads", async ({ page, baseURL, isMobile }) => {
  const { notices } = await seed(page, baseURL!, 2, isMobile);
  await page.goto("/app/notifications");
  const inbox = page.getByRole("region", { name: "Notifications", exact: true });
  const row = inbox.locator(`[data-notification-id="${notices[1].id}"]`);
  await expect(row).toBeVisible();
  let writes = 0;
  const failed = gate();
  const saved = gate();
  await page.route("**/api/notifications/*/read", async route => {
    if (++writes === 1) { await failed.promise; await route.fulfill({ status: 503, contentType: "application/json", body: "{}" }); }
    else { await saved.promise; await route.continue(); }
  });
  await row.getByRole("button", { name: "Mark as read", exact: true }).click();
  const pending = row.getByRole("button", { name: "Marking as read…", exact: true });
  await expect(pending).toBeFocused();
  await expect(pending).toBeDisabled();
  await pending.press("Enter");
  await expect.poll(() => writes).toBe(1);
  failed.release();
  const error = row.getByRole("alert");
  await expect(error).toBeFocused();
  await expect(error).toHaveText("Could not mark the notification as read.");
  await expect(row.getByRole("button", { name: "Mark as read", exact: true })).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
  const refreshed = page.waitForResponse(response => response.url().endsWith("/api/notifications") && response.request().method() === "GET");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await refreshed;
  await expect(inbox.getByRole("button", { name: "Refresh notifications", exact: true })).toBeEnabled();
  await expect(error).toHaveText("Could not mark the notification as read.");
  await page.screenshot({ path: test.info().outputPath("inbox-read-error.png") });
  await row.getByRole("button", { name: "Mark as read", exact: true }).click();
  await expect(pending).toBeFocused();
  await page.route("**/api/notifications", route => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  saved.release();
  const read = row.locator("[data-notification-read]");
  await expect(read).toBeFocused();
  await expect(row.getByRole("button", { name: "Mark as read", exact: true })).toHaveCount(0);
  await expect(inbox.getByText("1 unread", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Notifications, 1 unread", exact: true })).toBeVisible();
  await expect(inbox.getByRole("alert")).toHaveText("Could not load notifications.");
  const prisma = new PrismaClient();
  try { expect((await prisma.notification.findUniqueOrThrow({ where: { id: notices[1].id } })).readAt).not.toBeNull(); }
  finally { await prisma.$disconnect(); }
  expect(writes).toBe(2);
  await inbox.getByRole("button", { name: "Refresh notifications", exact: true }).click();
  await expect(inbox.getByRole("alert")).toBeFocused();
  await page.unroute("**/api/notifications");
  await page.reload();
  await expect(inbox.getByText("1 unread", { exact: true })).toBeVisible();
  await expect(read).toBeVisible();
});

test("a confirmed read cancels stale inbox data and refresh completion preserves separate link focus", async ({ page, baseURL, isMobile }) => {
  const { notices } = await seed(page, baseURL!, 2, isMobile);
  await page.goto("/app/notifications");
  const inbox = page.getByRole("region", { name: "Notifications", exact: true });
  const row = inbox.locator(`[data-notification-id="${notices[1].id}"]`);
  await expect(row).toBeVisible();
  const write = gate();
  await page.route("**/api/notifications/*/read", async route => { await write.promise; await route.continue(); });
  await row.getByRole("button", { name: "Mark as read", exact: true }).click();
  await expect(row.getByRole("button", { name: "Marking as read…", exact: true })).toBeFocused();
  const stale = gate();
  const snapshotReady = gate();
  const staleFinished = gate();
  const fresh = gate();
  let reads = 0;
  await page.route("**/api/notifications", async route => {
    if (++reads === 1) {
      const response = await route.fetch();
      snapshotReady.release();
      await stale.promise;
      await route.fulfill({ response });
      staleFinished.release();
    } else { await fresh.promise; await route.continue(); }
  });
  await inbox.getByRole("button", { name: "Refresh notifications", exact: true }).click();
  await snapshotReady.promise;
  const canceled = page.waitForEvent("requestfailed", request => request.url().endsWith("/api/notifications"));
  write.release();
  await canceled;
  await expect(row.locator("[data-notification-read]")).toBeVisible();
  await expect(inbox.getByText("1 unread", { exact: true })).toBeVisible();
  await expect.poll(() => reads).toBe(2);
  const link = row.getByRole("link");
  await link.focus();
  stale.release();
  await staleFinished.promise;
  fresh.release();
  await expect(inbox.getByRole("button", { name: "Refresh notifications", exact: true })).toBeEnabled();
  await expect(link).toBeFocused();
  await expect(row.locator("[data-notification-read]")).toBeVisible();
  await expect(inbox.getByText("1 unread", { exact: true })).toBeVisible();
  expect(reads).toBe(2);
});
