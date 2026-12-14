import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const january = "2026-01-01T00:30:00.000Z";
const june = "2026-06-01T00:30:00.000Z";
async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Date Tester", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Calendar studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "New year launch" } });
    const task = await prisma.task.create({ data: { projectId: project.id, assigneeId: user.id, title: "Calendar date stays fixed", dueDate: new Date("2026-01-01T00:00:00.000Z") } });
    await prisma.comment.createMany({ data: [january, june].map((createdAt, i) => ({ taskId: task.id, authorId: user.id, body: `Time zone check ${i}`, createdAt: new Date(createdAt) })) });
    await prisma.notification.create({ data: { userId: user.id, taskId: task.id, kind: "TASK_ASSIGNED", createdAt: new Date(january) } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { task, path: `/app/workspaces/${workspace.id}/projects/${project.id}` };
  } finally { await prisma.$disconnect(); }
}

for (const zone of ["America/Los_Angeles", "Australia/Sydney"]) {
  test.describe(zone, () => {
    test.use({ timezoneId: zone });
    test("calendar dates stay fixed and timestamps show local time with daylight-saving offsets", async ({ page, baseURL, isMobile }) => {
      const { task, path } = await seed(page, baseURL!);
      if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
      await page.goto("/app");
      const due = page.locator('time[datetime="2026-01-01"]');
      await expect(due).toHaveText("1 Jan 2026");
      await page.getByRole("link", { name: /Calendar date stays fixed/ }).click();
      const panel = page.getByRole("dialog", { name: task.title, exact: true });
      await expect(panel.locator('time[datetime="2026-01-01"]')).toHaveText("1 Jan 2026");
      const winter = panel.locator(`time[datetime="${january}"]`);
      const summer = panel.locator(`time[datetime="${june}"]`);
      const la = zone === "America/Los_Angeles";
      await expect(winter).toContainText(la ? "31 Dec 2025" : "1 Jan 2026");
      await expect(winter).toContainText(la ? "4:30" : "11:30");
      await expect(winter).toContainText(la ? /PST|GMT-8/ : /AEDT|GMT\+11/);
      await expect(summer).toContainText(la ? /31 May 2026/ : /1 Jun(?:e)? 2026/);
      await expect(summer).toContainText(la ? "5:30" : "10:30");
      await expect(summer).toContainText(la ? /PDT|GMT-7/ : /AEST|GMT\+10/);
      const timestampText = await winter.textContent();
      await page.screenshot({ path: test.info().outputPath("task-dates.png") });
      await panel.getByRole("button", { name: "Edit task", exact: true }).click();
      await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("2026-01-01");
      await page.keyboard.press("Escape");
      await expect(page.getByLabel("Kanban board").locator('time[datetime="2026-01-01"]')).toHaveText("Due 1 Jan 2026");
      await page.getByRole("button", { name: "List", exact: true }).click();
      await expect(page.locator('.task-list-view time[datetime="2026-01-01"]')).toHaveText("Due 1 Jan 2026");
      await page.goto("/app/notifications");
      const notice = page.locator(`.notification-list time[datetime="${january}"]`);
      await expect(notice).toHaveText(timestampText!);
      await expect(notice).toContainText(la ? "31 Dec 2025" : "1 Jan 2026");
      await expect(notice).toContainText(la ? /PST|GMT-8/ : /AEDT|GMT\+11/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath("notification-dates.png") });
      await page.goto(`${path}?task=${task.id}`);
      await expect(page.getByRole("dialog", { name: task.title, exact: true }).locator('time[datetime="2026-01-01"]')).toHaveText("1 Jan 2026");
    });
  });
}
