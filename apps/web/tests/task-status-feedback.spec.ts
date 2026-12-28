import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import { seedSession } from "./fixtures/session";

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

async function seed(page: Page, origin: string, mobile: boolean, archived = false) {
  const user = await seedSession(page, origin, "Alexandra".repeat(8));
  const prisma = new PrismaClient();
  try {
    const workspace = await prisma.workspace.create({ data: { name: "Delivery studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Release handoff", archivedAt: archived ? new Date() : null } });
    const first = await prisma.task.create({ data: { projectId: project.id, title: "LongTaskTitle".repeat(9), priority: "HIGH", assigneeId: user.id, dueDate: new Date("2027-01-15T00:00:00Z") } });
    const second = await prisma.task.create({ data: { projectId: project.id, title: "Review release checklist", priority: "LOW" } });
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { first, second, path: `/app/workspaces/${workspace.id}/projects/${project.id}`, api: `/api/workspaces/${workspace.id}/projects/${project.id}/tasks` };
  } finally { await prisma.$disconnect(); }
}

test("list status failures stay with their task and retry persists the requested status", async ({ page, baseURL, isMobile }) => {
  const { first, api, path } = await seed(page, baseURL!, isMobile);
  await page.goto(`${path}?view=list`);
  const card = page.locator(".board-card").filter({ hasText: first.title });
  const control = card.getByRole("combobox", { name: `Status for ${first.title}`, exact: true });
  await expect(control).toBeVisible();
  let requests = 0;
  const held = gate();
  await page.route(`**${api}/${first.id}/status`, async route => {
    requests++;
    if (requests === 1) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Connection interrupted. Try again." }) });
    else { await held.promise; await route.continue(); }
  });
  await control.focus();
  await control.selectOption("IN_PROGRESS");
  await expect(card.getByRole("alert")).toBeVisible();
  await expect(card.getByRole("alert")).toBeFocused();
  await expect(control).toHaveAccessibleDescription(/Connection interrupted/);
  await expect(control).toHaveValue("TODO");
  await expect(card.getByText("High priority", { exact: true })).toBeVisible();
  await expect(card.getByText("Due 15 Jan 2027", { exact: true })).toBeVisible();
  await card.screenshot({ path: test.info().outputPath("task-status-error.png") });
  const retry = card.getByRole("button", { name: "Try again", exact: true });
  await retry.click();
  await expect(card.getByRole("button", { name: "Saving…", exact: true })).toBeFocused();
  await expect(control).toBeDisabled();
  await expect(card.getByText("Saving status…", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Saving…", exact: true }).press("Enter");
  expect(requests).toBe(2);
  held.release();
  await expect(card.getByRole("link").getByText("In progress", { exact: true })).toBeVisible();
  await expect(control).toBeFocused();
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await card.evaluate(el => getComputedStyle(el).display)).toBe(isMobile ? "block" : "grid");
  await page.reload();
  await expect(control).toHaveValue("IN_PROGRESS");
  await card.screenshot({ path: test.info().outputPath("task-status-saved.png") });
});

test("board status errors remain independent and completion preserves moved focus", async ({ page, baseURL, isMobile }) => {
  const { first, second, api, path } = await seed(page, baseURL!, isMobile);
  await page.goto(path);
  const firstCard = page.locator(".board-card").filter({ hasText: first.title });
  const secondCard = page.locator(".board-card").filter({ hasText: second.title });
  const held = gate(); const retry = gate(); let attempts = 0;
  await page.route(`**${api}/${first.id}/status`, async route => {
    attempts++;
    if (attempts === 1) { await held.promise; await route.fulfill({ status: 503, body: JSON.stringify({ error: "First task interrupted." }) }); }
    else { await retry.promise; await route.continue(); }
  });
  await page.route(`**${api}/${second.id}/status`, route => route.fulfill({ status: 503, body: JSON.stringify({ error: "Second task interrupted." }) }));
  await firstCard.getByRole("combobox").focus();
  await firstCard.getByRole("combobox").selectOption("IN_PROGRESS");
  const separateLink = secondCard.getByRole("link");
  await separateLink.focus(); held.release();
  await expect(firstCard.getByRole("alert")).toBeVisible();
  await expect(separateLink).toBeFocused();
  await secondCard.getByRole("combobox").focus();
  await secondCard.getByRole("combobox").selectOption("DONE");
  await expect(secondCard.getByRole("alert")).toBeVisible();
  await expect(firstCard.getByRole("alert")).toBeVisible();
  await firstCard.getByRole("button", { name: "Try again", exact: true }).click();
  await separateLink.focus(); retry.release();
  await expect(page.getByRole("region", { name: "In progress column", exact: true }).getByRole("link", { name: new RegExp(first.title) })).toBeVisible();
  await expect(firstCard.getByRole("alert")).toHaveCount(0);
  await expect(secondCard.getByRole("alert")).toBeVisible();
  await expect(separateLink).toBeFocused();
});

test("archived list rows stay readable and open shareable task panels by keyboard", async ({ page, baseURL, isMobile }) => {
  const { first, path } = await seed(page, baseURL!, isMobile, true);
  await page.goto(`${path}?view=list`);
  const card = page.locator(".board-card").filter({ hasText: first.title });
  await expect(card.getByRole("link")).toBeVisible();
  await expect(card.getByRole("combobox")).toHaveCount(0);
  await expect(card.getByRole("button")).toHaveCount(0);
  expect(await card.evaluate(el => getComputedStyle(el).display)).toBe("block");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const link = card.getByRole("link");
  await link.focus(); await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: first.title, exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "Edit task", exact: true })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("view")).toBe("list");
  expect(new URL(page.url()).searchParams.get("task")).toBe(first.id);
  if (isMobile) expect(Math.round((await panel.boundingBox())!.width)).toBe(320);
  else expect((await panel.boundingBox())!.x).toBeGreaterThan(0);
  await page.keyboard.press("Escape"); await expect(link).toBeFocused();
});

test("retry acknowledges a status already confirmed by live updates without writing twice", async ({ page, baseURL, isMobile }) => {
  const { first, api, path } = await seed(page, baseURL!, isMobile);
  await page.goto(`${path}?view=list`);
  const card = page.locator(".board-card").filter({ hasText: first.title });
  const control = card.getByRole("combobox");
  await expect(control).toBeVisible();
  await expect(page.getByText("Live updates connected", { exact: true })).toBeVisible();
  let requests = 0;
  const held = gate();
  await page.route(`**${api}/${first.id}/status`, async route => {
    requests++;
    await route.fetch();
    await held.promise;
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "The save response was interrupted." }) });
  });
  await control.focus(); await control.selectOption("IN_PROGRESS");
  await expect(card.getByRole("link").getByText("In progress", { exact: true })).toBeVisible();
  held.release();
  await expect(card.getByRole("alert")).toBeVisible();
  await card.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(control).toBeFocused();
  expect(requests).toBe(1);
  const response = await page.request.get(api);
  expect(response.status()).toBe(200);
  const { tasks } = await response.json();
  expect(tasks.find((task: { id: string }) => task.id === first.id).version).toBe(first.version + 1);
  await page.reload(); await expect(control).toHaveValue("IN_PROGRESS");
});

test("an older save response cannot replace a newer live status", async ({ page, baseURL, isMobile }) => {
  const { first, api, path } = await seed(page, baseURL!, isMobile);
  await page.goto(`${path}?view=list`);
  const card = page.locator(".board-card").filter({ hasText: first.title });
  const control = card.getByRole("combobox");
  await expect(page.getByText("Live updates connected", { exact: true })).toBeVisible();
  const held = gate();
  await page.route(`**${api}/${first.id}/status`, async route => {
    const response = await route.fetch();
    await held.promise;
    await route.fulfill({ response });
  });
  await control.focus(); await control.selectOption("IN_PROGRESS");
  await expect(card.getByRole("link").getByText("In progress", { exact: true })).toBeVisible();
  const newer = await page.request.patch(`${api}/${first.id}/status`, { headers: { Origin: baseURL! }, data: { status: "DONE" } });
  expect(newer.status()).toBe(200);
  await expect(card.getByRole("link").getByText("Done", { exact: true })).toBeVisible();
  held.release();
  await expect(control).toBeEnabled();
  await expect(control).toHaveValue("DONE");
  const response = await page.request.get(api);
  const { tasks } = await response.json();
  expect(tasks.find((task: { id: string }) => task.id === first.id).version).toBe(first.version + 2);
  await page.reload(); await expect(control).toHaveValue("DONE");
});
