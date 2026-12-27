import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { seedSession } from "./fixtures/session";

async function seed(page: Page, origin: string, mobile: boolean) {
  const user = await seedSession(page, origin, "Progress Reviewer");
  const prisma = new PrismaClient();
  try {
    const workspace = await prisma.workspace.create({ data: { name: "Release studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const cases = [
      { name: "First idea", statuses: [], text: "No tasks yet", expectedDescription: "Add the first task to start tracking progress." },
      { name: "Not started", statuses: ["TODO", "IN_PROGRESS"], text: "0% complete", expectedDescription: "0 of 2 tasks completed" },
      { name: "LongProjectTitle".repeat(6), statuses: ["DONE", "IN_PROGRESS", "TODO"], text: "33% complete", expectedDescription: "1 of 3 tasks completed" },
      { name: "Ready to ship", statuses: ["DONE"], text: "100% complete", expectedDescription: "1 of 1 task completed" },
    ];
    const projects = [];
    for (const [index, entry] of cases.entries()) {
      const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: entry.name, updatedAt: new Date(Date.UTC(2026, 0, 1) + index * 1000) } });
      const tasks = entry.statuses.map((status, position) => ({ id: randomUUID(), projectId: project.id, title: `Delivery task ${position + 1}`, status: status as "TODO" | "IN_PROGRESS" | "DONE" }));
      if (tasks.length) await prisma.task.createMany({ data: tasks });
      projects.push({ ...entry, ...project, tasks });
    }
    await prisma.project.create({ data: { workspaceId: workspace.id, name: "Archived work", archivedAt: new Date() } });
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { workspace, projects };
  } finally { await prisma.$disconnect(); }
}

test("dashboard shows real project completion and fits empty, long and finished rows", async ({ page, baseURL, isMobile }) => {
  const { projects } = await seed(page, baseURL!, isMobile);
  await page.goto("/app");
  const list = page.getByRole("region", { name: "Active project list", exact: true });
  await expect(list.getByRole("progressbar")).toHaveCount(4);
  await expect(list.getByRole("link", { name: /Archived work/ })).toHaveCount(0);
  await list.scrollIntoViewIfNeeded();
  await list.screenshot({ path: test.info().outputPath("dashboard-project-completion.png") });
  for (const project of projects) {
    const progress = list.getByRole("progressbar", { name: `Completion for ${project.name}`, exact: true });
    await expect(progress).toHaveAttribute("value", String(project.tasks.filter(task => task.status === "DONE").length));
    await expect(progress).toHaveAttribute("max", String(project.tasks.length || 1));
    await expect(progress).toHaveAttribute("aria-valuetext", project.text);
    await expect(progress).toHaveAccessibleDescription(project.expectedDescription);
    expect(await progress.evaluate(el => el.tagName)).toBe("PROGRESS");
    expect(await progress.evaluate(el => getComputedStyle(el).appearance)).toBe("none");
    expect(await progress.evaluate(el => el.tabIndex)).toBe(-1);
  }
  expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const dashboard = page.getByRole("region", { name: "Workspace dashboard", exact: true });
  expect(await dashboard.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await dashboard.evaluate(el => getComputedStyle(el).animationName)).toBe("content-enter");
  expect(await dashboard.evaluate(el => parseFloat(getComputedStyle(el).animationDuration))).toBeLessThanOrEqual(.25);
  await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
  expect(await list.getByRole("progressbar").first().evaluate(el => getComputedStyle(el).appearance)).toBe("auto");
});

test("project progress refreshes from persisted tasks and empty projects open by keyboard", async ({ page, baseURL, isMobile }) => {
  const { workspace, projects } = await seed(page, baseURL!, isMobile);
  const [empty, , partial] = projects;
  await page.goto("/app");
  const progress = page.getByRole("progressbar", { name: `Completion for ${partial.name}`, exact: true });
  await expect(progress).toHaveAttribute("value", "1");
  const response = await page.request.patch(`/api/workspaces/${workspace.id}/projects/${partial.id}/tasks/${partial.tasks[1].id}/status`, { headers: { Origin: baseURL! }, data: { status: "DONE" } });
  expect(response.status()).toBe(200);
  await page.getByRole("button", { name: "Refresh dashboard", exact: true }).click();
  await expect(progress).toHaveAttribute("value", "2");
  await expect(progress).toHaveAttribute("aria-valuetext", "67% complete");
  await expect(progress).toHaveAccessibleDescription("2 of 3 tasks completed");
  await page.reload();
  await expect(progress).toHaveAttribute("value", "2");
  const projectLink = page.getByRole("region", { name: "Active project list", exact: true }).getByRole("link", { name: new RegExp(empty.name) });
  await projectLink.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/projects/${empty.id}$`));
  await page.getByRole("button", { name: "New task", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "New task", exact: true });
  await panel.getByRole("textbox", { name: "Task title", exact: true }).fill("First shipped task");
  await panel.getByRole("combobox", { name: "Status", exact: true }).selectOption("DONE");
  await panel.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "First shipped task", exact: true })).toBeVisible();
  await page.goto("/app");
  const createdProgress = page.getByRole("progressbar", { name: `Completion for ${empty.name}`, exact: true });
  await expect(createdProgress).toHaveAttribute("value", "1");
  await expect(createdProgress).toHaveAttribute("max", "1");
  await expect(createdProgress).toHaveAttribute("aria-valuetext", "100% complete");
  await expect(createdProgress).toHaveAccessibleDescription("1 of 1 task completed");
});
