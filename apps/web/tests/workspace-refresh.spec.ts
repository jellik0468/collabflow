import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Workspace Owner", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const first = await prisma.workspace.create({ data: { name: "Design studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const second = await prisma.workspace.create({ data: { name: "Operations", members: { create: { userId: user.id, role: "MEMBER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: first.id, name: "Private studio project" } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: `collabflow-workspace:${user.id}`, value: first.id });
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { user, first, second, project };
  } finally { await prisma.$disconnect(); }
}

async function openMenu(page: Page, mobile: boolean) {
  if (mobile) await page.getByRole("button", { name: "Open menu", exact: true }).click();
}

test("leaving a pending workspace creation preserves navigation and unlocks a separate draft", async ({ page, baseURL, isMobile }) => {
  const { first, user } = await seed(page, baseURL!);
  await page.goto("/app");
  await openMenu(page, isMobile);
  const management = page.getByRole("region", { name: "Workspace management", exact: true });
  await management.getByRole("button", { name: "New workspace", exact: true }).click();
  await management.getByLabel("Workspace name", { exact: true }).fill("Saved in the background");
  let release = () => {};
  let resolveSaved!: (id: string) => void;
  const saved = new Promise<string>(resolve => { resolveSaved = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let aborted = false;
  page.on("requestfailed", request => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/workspaces") aborted = true; });
  await page.route("**/api/workspaces", async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    resolveSaved((await response.json()).workspace.id);
    await gate;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await management.getByRole("button", { name: "Create workspace", exact: true }).click();
    const savedId = await saved;
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/app\/settings$/);
    await expect(management.locator(".workspace-form")).toHaveCount(0);
    await expect.poll(() => aborted).toBe(true);
    await expect(page.getByRole("region", { name: "Settings content", exact: true })).toBeFocused();
    await openMenu(page, isMobile);
    const picker = management.getByRole("combobox", { name: "Workspace", exact: true });
    await expect(picker.locator("option", { hasText: "Saved in the background" })).toHaveCount(1);
    await expect(picker).toHaveValue(first.id);
    await management.getByRole("button", { name: "New workspace", exact: true }).click();
    const name = management.getByLabel("Workspace name", { exact: true });
    await name.fill("My separate draft");
    release();
    await expect(name).toHaveValue("My separate draft");
    await expect(name).toBeFocused();
    await expect(page).toHaveURL(/\/app\/settings$/);
    expect(await page.evaluate(key => localStorage.getItem(key), `collabflow-workspace:${user.id}`)).toBe(first.id);
    const prisma = new PrismaClient();
    try { expect(await prisma.workspace.findUniqueOrThrow({ where: { id: savedId } })).toMatchObject({ name: "Saved in the background" }); }
    finally { await prisma.$disconnect(); }
  } finally { release(); }
});

test("a workspace rename cancels an older refresh so delayed reads cannot replace saved metadata", async ({ page, baseURL, isMobile }) => {
  const { first } = await seed(page, baseURL!);
  await page.goto("/app");
  await openMenu(page, isMobile);
  const management = page.getByRole("region", { name: "Workspace management", exact: true });
  await expect(management.getByRole("combobox", { name: "Workspace", exact: true })).toHaveValue(first.id);
  let release = () => {};
  let readReady = () => {};
  const ready = new Promise<void>(resolve => { readReady = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  let aborted = false;
  page.on("requestfailed", request => { if (request.method() === "GET" && new URL(request.url()).pathname === "/api/workspaces") aborted = true; });
  await page.route("**/api/workspaces", async route => {
    if (route.request().method() !== "GET" || held) { await route.continue(); return; }
    held = true;
    const response = await route.fetch();
    readReady();
    await gate;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await management.getByRole("button", { name: "Refresh workspaces", exact: true }).click();
    await ready;
    await management.getByRole("button", { name: "Rename", exact: true }).click();
    await management.getByLabel("Workspace name", { exact: true }).fill("Renamed studio");
    await management.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(management.getByText("Workspace renamed.", { exact: true })).toBeVisible();
    await expect.poll(() => aborted).toBe(true);
    release();
    await expect(management.getByRole("combobox", { name: "Workspace", exact: true }).locator("option:checked")).toHaveText("Renamed studio");
    await page.reload();
    await openMenu(page, isMobile);
    await expect(management.getByRole("combobox", { name: "Workspace", exact: true }).locator("option:checked")).toHaveText("Renamed studio");
  } finally { release(); }
});

test("workspace refresh retains long rename drafts, linked errors and keyboard focus through retry", async ({ page, baseURL, isMobile }) => {
  await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  await page.goto("/app");
  await openMenu(page, isMobile);
  const management = page.getByRole("region", { name: "Workspace management", exact: true });
  await management.getByRole("button", { name: "Rename", exact: true }).click();
  const name = management.getByLabel("Workspace name", { exact: true });
  await name.fill("   ");
  await management.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(name).toHaveAccessibleDescription("Enter a workspace name.");
  await name.fill("Studio ".repeat(11) + "ABC");
  await expect(name).toHaveAccessibleDescription("80 / 80 characters");
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  await page.route("**/api/workspaces", async route => {
    if (route.request().method() !== "GET") { await route.continue(); return; }
    if (++reads === 1) { await gate; await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Workspace refresh unavailable." }) }); }
    else await route.continue();
  });
  try {
    const refresh = management.getByRole("button", { name: "Refresh workspaces", exact: true });
    await refresh.click();
    await expect(refresh).toBeFocused();
    await expect(refresh).toBeDisabled();
    await refresh.press("Enter");
    await expect.poll(() => reads).toBe(1);
    release();
    const error = management.locator(".workspace-refresh").getByRole("alert");
    await expect(error).toHaveText("Could not refresh workspaces.");
    await expect(refresh).toBeFocused();
    await expect(refresh).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
    await expect(name).toHaveValue("Studio ".repeat(11) + "ABC");
    if (isMobile) { await page.setViewportSize({ width: 390, height: 500 }); await name.focus(); await expect(name).toBeInViewport(); }
    await page.screenshot({ path: test.info().outputPath("workspace-refresh-draft.png"), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await refresh.click();
    await expect(management.locator(".workspace-refresh").getByRole("status")).toHaveText("Workspaces are up to date.");
    await expect(refresh).toBeFocused();
    await expect(name).toHaveValue("Studio ".repeat(11) + "ABC");
    await expect(name).toHaveAccessibleDescription("80 / 80 characters");
    expect(reads).toBe(2);
  } finally { release(); }
});

test("refreshing current memberships clears an unavailable workspace and closes its editor", async ({ page, baseURL, isMobile }) => {
  const { user, first, second } = await seed(page, baseURL!);
  await page.goto(`/app/workspaces/${first.id}/projects`);
  await expect(page.getByRole("link", { name: /Private studio project/ })).toBeVisible();
  await openMenu(page, isMobile);
  const management = page.getByRole("region", { name: "Workspace management", exact: true });
  await management.getByRole("button", { name: "Rename", exact: true }).click();
  await management.getByLabel("Workspace name", { exact: true }).fill("A retained but unauthorized draft");
  const prisma = new PrismaClient();
  try { await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: first.id, userId: user.id } } }); }
  finally { await prisma.$disconnect(); }
  await management.getByRole("button", { name: "Refresh workspaces", exact: true }).click();
  await expect(management.locator(".workspace-form")).toHaveCount(0);
  await expect(management.getByRole("button", { name: "Rename", exact: true })).toHaveCount(0);
  await expect(management.getByRole("combobox", { name: "Workspace", exact: true }).locator(`option[value="${first.id}"]`)).toHaveCount(0);
  if (isMobile) await page.getByRole("button", { name: "Close menu", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Workspace unavailable", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Private studio project/ })).toHaveCount(0);
  await openMenu(page, isMobile);
  await management.getByRole("combobox", { name: "Workspace", exact: true }).selectOption(second.id);
  if (isMobile) await page.getByRole("button", { name: "Close menu", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Operations", exact: true })).toBeVisible();
});
