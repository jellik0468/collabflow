import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Workspace Owner", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Original studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { user, workspace };
  } finally { await prisma.$disconnect(); }
}
async function openForm(page: Page, mobile: boolean) {
  await page.goto("/app");
  if (mobile) await page.getByRole("button", { name: "Open menu", exact: true }).click();
  const management = page.getByRole("region", { name: "Workspace management", exact: true });
  await management.getByRole("button", { name: "New workspace", exact: true }).click();
  return management;
}

async function uncertainCreate(page: Page) {
  let savedId = "";
  const keys: string[] = [];
  await page.route("**/api/workspaces", async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    keys.push(route.request().headers()["idempotency-key"]);
    const response = await route.fetch();
    if (keys.length === 1) {
      expect(response.status()).toBe(201);
      savedId = (await response.json()).workspace.id;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "The save response could not be confirmed." }) });
    } else await route.fulfill({ response });
  });
  return { keys, id: () => savedId };
}

test("retrying an uncertain workspace creation confirms exactly one saved workspace", async ({ page, baseURL, isMobile }) => {
  const { user } = await seed(page, baseURL!);
  const management = await openForm(page, isMobile);
  const save = await uncertainCreate(page);
  const name = management.getByLabel("Workspace name", { exact: true });
  await name.fill("Retry-safe studio");
  await management.getByRole("button", { name: "Create workspace", exact: true }).click();
  await expect(management.getByRole("alert")).toBeFocused();
  await expect(name).toHaveValue("Retry-safe studio");
  await expect(management.getByRole("region", { name: "Workspace creation recovery" })).toContainText("Retry to confirm the same workspace.");
  await management.getByRole("button", { name: "Retry creation", exact: true }).click();
  await expect(management.getByText("Workspace created.", { exact: true })).toBeAttached();
  expect(save.keys).toHaveLength(2);
  expect(save.keys[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(save.keys[1]).toBe(save.keys[0]);
  const prisma = new PrismaClient();
  try {
    expect(await prisma.workspaceCreation.count({ where: { userId: user.id } })).toBe(1);
    expect(await prisma.workspace.count({ where: { members: { some: { userId: user.id } } } })).toBe(2);
  } finally { await prisma.$disconnect(); }
  await page.reload();
  if (isMobile) await page.getByRole("button", { name: "Open menu", exact: true }).click();
  await expect(management.getByRole("combobox", { name: "Workspace", exact: true })).toHaveValue(save.id());
});

test("a revised uncertain draft stays separate from the saved workspace and can recover through a read failure", async ({ page, baseURL, isMobile }) => {
  await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  const management = await openForm(page, isMobile);
  const save = await uncertainCreate(page);
  const name = management.getByLabel("Workspace name", { exact: true });
  await name.fill("Saved studio");
  await management.getByRole("button", { name: "Create workspace", exact: true }).click();
  await expect(management.getByRole("button", { name: "Retry creation", exact: true })).toBeVisible();
  await name.fill("My revised unsaved studio");
  await management.getByRole("button", { name: "Retry creation", exact: true }).click();
  const open = management.getByRole("button", { name: "Open saved workspace", exact: true });
  await expect(open).toBeVisible();
  await expect(management.getByRole("alert")).toBeFocused();
  await expect(name).toHaveValue("My revised unsaved studio");
  await expect(management.getByRole("button", { name: "Create workspace", exact: true })).toHaveCount(0);
  await name.press("Enter");
  expect(save.keys).toHaveLength(2);
  let failedRead = false;
  await page.route("**/api/workspaces", async route => {
    if (route.request().method() === "GET" && !failedRead) {
      failedRead = true;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Workspaces are temporarily unavailable." }) });
    } else await route.fallback();
  });
  await open.click();
  await expect(management.getByRole("alert")).toHaveText("Workspaces are temporarily unavailable.");
  await expect(name).toHaveValue("My revised unsaved studio");
  if (isMobile) await page.setViewportSize({ width: 390, height: 500 });
  await open.focus(); await expect(open).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await management.locator(".workspace-create-recovery").evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await page.screenshot({ path: test.info().outputPath("workspace-creation-recovery.png"), fullPage: true });
  await open.press("Enter");
  await expect(management.getByText("Saved workspace opened.", { exact: true })).toBeAttached();
  expect(save.keys).toHaveLength(2);
  const prisma = new PrismaClient();
  try { expect((await prisma.workspace.findUniqueOrThrow({ where: { id: save.id() } })).name).toBe("Saved studio"); }
  finally { await prisma.$disconnect(); }
  await expect(management.getByRole("combobox", { name: "Workspace", exact: true })).toHaveValue(save.id());
});

test("a removed saved workspace is not recreated and a new form starts a separate intent", async ({ page, baseURL, isMobile }) => {
  const { user } = await seed(page, baseURL!);
  const management = await openForm(page, isMobile);
  const save = await uncertainCreate(page);
  const name = management.getByLabel("Workspace name", { exact: true });
  await name.fill("Saved studio");
  await management.getByRole("button", { name: "Create workspace", exact: true }).click();
  await expect(management.getByRole("button", { name: "Retry creation", exact: true })).toBeVisible();
  const prisma = new PrismaClient();
  try {
    await prisma.workspace.delete({ where: { id: save.id() } });
    await management.getByRole("button", { name: "Retry creation", exact: true }).click();
    await expect(management.getByRole("region", { name: "Workspace creation recovery" })).toContainText("The saved workspace was removed.");
    await expect(management.getByRole("button", { name: "Retry creation", exact: true })).toHaveCount(0);
    await expect(name).toHaveValue("Saved studio");
    await name.press("Enter"); expect(save.keys).toHaveLength(2);
    expect(await prisma.workspace.count({ where: { members: { some: { userId: user.id } } } })).toBe(1);
    await management.getByRole("button", { name: "Cancel", exact: true }).click();
    await management.getByRole("button", { name: "New workspace", exact: true }).click();
    await name.fill("Saved studio");
    await management.getByRole("button", { name: "Create workspace", exact: true }).click();
    await expect(management.getByText("Workspace created.", { exact: true })).toBeAttached();
    expect(save.keys).toHaveLength(3);
    expect(save.keys[2]).not.toBe(save.keys[0]);
    expect(await prisma.workspaceCreation.count({ where: { userId: user.id } })).toBe(2);
  } finally { await prisma.$disconnect(); }
});

test("leaving a pending saved-workspace recovery preserves the new route and selection", async ({ page, baseURL, isMobile }) => {
  const { workspace } = await seed(page, baseURL!);
  const management = await openForm(page, isMobile);
  const save = await uncertainCreate(page);
  const name = management.getByLabel("Workspace name", { exact: true });
  await name.fill("Saved studio");
  await management.getByRole("button", { name: "Create workspace", exact: true }).click();
  await expect(management.getByRole("button", { name: "Retry creation", exact: true })).toBeVisible();
  await name.fill("Revised draft");
  await management.getByRole("button", { name: "Retry creation", exact: true }).click();
  const open = management.getByRole("button", { name: "Open saved workspace", exact: true });
  await expect(open).toBeVisible();
  let release = () => {}; let ready = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const received = new Promise<void>(resolve => { ready = resolve; });
  let aborted = false;
  page.on("requestfailed", request => { if (request.method() === "GET" && new URL(request.url()).pathname === "/api/workspaces") aborted = true; });
  await page.route("**/api/workspaces", async route => {
    if (route.request().method() !== "GET") { await route.fallback(); return; }
    const response = await route.fetch(); ready(); await gate;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await open.click(); await received;
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/app\/settings$/);
    await expect.poll(() => aborted).toBe(true);
    release();
    await expect(page.getByRole("region", { name: "Settings content", exact: true })).toBeFocused();
    if (isMobile) await page.getByRole("button", { name: "Open menu", exact: true }).click();
    await expect(management.getByRole("combobox", { name: "Workspace", exact: true })).toHaveValue(workspace.id);
    await expect(management.locator(".workspace-form")).toHaveCount(0);
    expect(save.keys).toHaveLength(2);
  } finally { release(); }
});
