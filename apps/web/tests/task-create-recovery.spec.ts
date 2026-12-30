import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import { seedSession } from "./fixtures/session";

async function seed(page: Page, origin: string, mobile: boolean) {
  const user = await seedSession(page, origin, "Creation Reviewer");
  const prisma = new PrismaClient();
  try {
    const workspace = await prisma.workspace.create({ data: { name: "Creation studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Reliable delivery" } });
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { user, project, path: `/app/workspaces/${workspace.id}/projects/${project.id}?view=list&newTask=1`, api: `/api/workspaces/${workspace.id}/projects/${project.id}/tasks` };
  } finally { await prisma.$disconnect(); }
}

async function fillDraft(page: Page, userId: string) {
  const panel = page.getByRole("dialog", { name: "New task", exact: true });
  await panel.getByRole("textbox", { name: "Task title", exact: true }).fill("Confirm launch delivery");
  await panel.getByRole("textbox", { name: "Description", exact: true }).fill("This complete draft survives an interrupted confirmation.");
  await panel.getByRole("combobox", { name: "Status", exact: true }).selectOption("IN_PROGRESS");
  await panel.getByRole("combobox", { name: "Priority", exact: true }).selectOption("HIGH");
  await panel.getByRole("combobox", { name: "Assignee", exact: true }).selectOption(userId);
  await panel.getByLabel("Due date", { exact: true }).fill("2027-01-15");
  return panel;
}

test("retry after a lost creation response confirms one task and one assignment notification", async ({ page, baseURL, isMobile }) => {
  const { user, project, path, api } = await seed(page, baseURL!, isMobile);
  await page.goto(path);
  const panel = await fillDraft(page, user.id);
  let writes = 0; let originalId = ""; const keys: (string | undefined)[] = [];
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    keys.push(route.request().headers()["idempotency-key"]);
    if (++writes === 1) {
      const response = await route.fetch(); originalId = (await response.json()).task.id;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Creation confirmation was interrupted." }) });
    } else await route.continue();
  });
  await panel.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(panel.getByRole("alert")).toBeFocused();
  await expect(panel.getByRole("textbox", { name: "Task title", exact: true })).toHaveValue("Confirm launch delivery");
  await expect(panel.getByRole("combobox", { name: "Status", exact: true })).toHaveValue("IN_PROGRESS");
  await expect(panel.getByRole("combobox", { name: "Priority", exact: true })).toHaveValue("HIGH");
  await expect(panel.getByRole("combobox", { name: "Assignee", exact: true })).toHaveValue(user.id);
  await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("2027-01-15");
  await panel.screenshot({ path: test.info().outputPath("creation-retry-draft.png") });
  await panel.getByRole("button", { name: /^(Create task|Retry creation)$/ }).click();
  await expect(page.getByRole("dialog", { name: "Confirm launch delivery", exact: true })).toBeVisible();
  const prisma = new PrismaClient();
  try {
    expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { task: { projectId: project.id }, kind: "TASK_ASSIGNED" } })).toBe(1);
  } finally { await prisma.$disconnect(); }
  expect(new URL(page.url()).searchParams.get("task")).toBe(originalId);
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(keys[1]).toBe(keys[0]);
  await page.reload();
  await expect(page.locator(".board-card")).toHaveCount(1);
});

test("revised drafts after an uncertain save can open the original task without another creation", async ({ page, baseURL, isMobile }) => {
  const { user, project, path, api } = await seed(page, baseURL!, isMobile);
  await page.goto(path); const panel = await fillDraft(page, user.id);
  let writes = 0; let originalId = "";
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    if (++writes === 1) {
      const response = await route.fetch(); originalId = (await response.json()).task.id;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Confirmation unavailable. Retry safely." }) });
    } else await route.continue();
  });
  await panel.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await panel.getByRole("textbox", { name: "Task title", exact: true }).fill("Revised unsaved title");
  await panel.getByRole("button", { name: "Retry creation", exact: true }).click();
  await expect(panel.getByRole("alert")).toBeFocused();
  await expect(panel.getByRole("textbox", { name: "Task title", exact: true })).toHaveValue("Revised unsaved title");
  const recovery = panel.getByRole("region", { name: "Task creation recovery", exact: true });
  await expect(recovery.getByRole("button", { name: "Open saved task", exact: true })).toBeVisible();
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await recovery.screenshot({ path: test.info().outputPath("creation-confirmed-review.png") });
  await recovery.getByRole("button", { name: "Open saved task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Confirm launch delivery", exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("task")).toBe(originalId);
  const prisma = new PrismaClient();
  try { expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(1); }
  finally { await prisma.$disconnect(); }
});

test("a draft revised after a failed uncommitted request retries once and keeps focus while saving", async ({ page, baseURL, isMobile }) => {
  const { user, project, path, api } = await seed(page, baseURL!, isMobile);
  await page.goto(path); const panel = await fillDraft(page, user.id);
  let writes = 0; let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    if (++writes === 1) await route.fulfill({ status: 503, body: JSON.stringify({ error: "Try once more." }) });
    else { await held; await route.continue(); }
  });
  await panel.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await panel.getByRole("textbox", { name: "Task title", exact: true }).fill("Updated valid draft");
  await panel.getByRole("button", { name: "Retry creation", exact: true }).click();
  const saving = panel.getByRole("button", { name: "Saving…", exact: true });
  await expect(saving).toBeFocused(); await saving.press("Enter");
  await expect.poll(() => writes).toBe(2); release();
  await expect(page.getByRole("dialog", { name: "Updated valid draft", exact: true })).toBeVisible();
  const prisma = new PrismaClient();
  try { expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(1); }
  finally { await prisma.$disconnect(); }
});

test("an old creation confirmation cannot replace a separately opened draft", async ({ page, baseURL, isMobile }) => {
  const { user, path, api } = await seed(page, baseURL!, isMobile);
  await page.goto(path); const panel = await fillDraft(page, user.id);
  let release = () => {}; let finishRoute = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const routeDone = new Promise<void>(resolve => { finishRoute = resolve; });
  const outcome = new Promise<"finished" | "failed">(resolve => {
    const matches = (request: { url(): string; method(): string }) => request.url().endsWith(api) && request.method() === "POST";
    page.on("requestfinished", request => { if (matches(request)) resolve("finished"); });
    page.on("requestfailed", request => { if (matches(request)) resolve("failed"); });
  });
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    const response = await route.fetch(); await held;
    try { await route.fulfill({ response }); } finally { finishRoute(); }
  });
  await panel.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Saving…", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Close task panel", exact: true }).click();
  await page.getByRole("button", { name: "New task", exact: true }).click();
  const next = page.getByRole("dialog", { name: "New task", exact: true });
  await next.getByRole("textbox", { name: "Task title", exact: true }).fill("A separate unsaved draft");
  release(); await routeDone;
  if (await outcome === "finished") await expect(page.getByText("Task created.", { exact: true })).toBeVisible();
  await expect(next.getByRole("textbox", { name: "Task title", exact: true })).toHaveValue("A separate unsaved draft");
  expect(new URL(page.url()).searchParams.get("newTask")).toBe("1");
});
