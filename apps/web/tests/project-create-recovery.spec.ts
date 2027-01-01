import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Studio Owner", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Design studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { workspace, path: `/app/workspaces/${workspace.id}/projects`, api: `/api/workspaces/${workspace.id}/projects` };
  } finally { await prisma.$disconnect(); }
}

async function loseFirstConfirmation(page: Page, api: string, committed = true) {
  let writes = 0;
  let savedId = "";
  const keys: (string | undefined)[] = [];
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    keys.push(route.request().headers()["idempotency-key"]);
    if (++writes !== 1) { await route.continue(); return; }
    if (committed) {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      savedId = (await response.json()).project.id;
    }
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Creation confirmation was interrupted." }) });
  });
  return { writes: () => writes, id: () => savedId, keys };
}

async function stored(workspaceId: string) {
  const prisma = new PrismaClient();
  try { return await prisma.project.findMany({ where: { workspaceId } }); }
  finally { await prisma.$disconnect(); }
}

test("retry after a lost project confirmation confirms the original saved project once", async ({ page, baseURL }) => {
  const { workspace, path, api } = await seed(page, baseURL!);
  await page.goto(path);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const form = page.locator(".project-form");
  await form.getByLabel("Project name", { exact: true }).fill("Confirm studio launch");
  await form.getByLabel(/Description/).fill("Keep every draft field.");
  const lost = await loseFirstConfirmation(page, api);
  await form.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(form.getByRole("alert")).toBeFocused();
  await expect(form.getByLabel(/Description/)).toHaveValue("Keep every draft field.");
  await page.getByRole("button", { name: "Refresh projects", exact: true }).click();
  await expect(page.getByRole("link", { name: /Confirm studio launch/ })).toHaveCount(1);
  // Both labels allow this test to demonstrate duplicate persisted data on the old implementation.
  await form.getByRole("button", { name: /^(Retry creation|Create project)$/ }).click();
  await expect(page.getByRole("heading", { name: "Confirm studio launch", exact: true })).toBeVisible();
  expect(await stored(workspace.id)).toHaveLength(1);
  await expect(page).toHaveURL(`${path}/${lost.id()}`);
  expect(lost.keys[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(new Set(lost.keys).size).toBe(1);
  await page.getByRole("link", { name: "Back to projects", exact: true }).click();
  await expect(page.getByRole("link", { name: /Confirm studio launch/ })).toHaveCount(1);
  await page.getByRole("link", { name: /Confirm studio launch/ }).click();
  await page.reload();
  await expect(page.getByText("Keep every draft field.", { exact: true })).toBeVisible();
});

test("revised uncertain project drafts can review the saved project without creating or overwriting it", async ({ page, baseURL, isMobile }) => {
  const { workspace, path, api } = await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  await page.goto(path);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const form = page.locator(".project-form");
  const name = form.getByLabel("Project name", { exact: true });
  await name.fill("Original saved project");
  const lost = await loseFirstConfirmation(page, api);
  await form.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(form.getByRole("alert")).toBeFocused();
  await expect(form.getByRole("button", { name: "Retry creation", exact: true })).toBeVisible();
  await name.fill("My revised draft");
  await form.getByLabel(/Description/).fill("Do not overwrite the earlier save.");
  await form.getByRole("button", { name: "Retry creation", exact: true }).click();
  await expect(form.getByRole("alert")).toBeFocused();
  const recovery = form.getByRole("region", { name: "Project creation recovery" });
  await expect(recovery.getByRole("status")).toHaveText(/Your revised draft is kept here/);
  await expect(name).toHaveValue("My revised draft");
  await expect(form.getByRole("button", { name: /^(Create project|Retry creation)$/ })).toHaveCount(0);
  expect((await stored(workspace.id)).map(project => project.name)).toEqual(["Original saved project"]);
  await expect(page.getByRole("link", { name: /Original saved project/ })).toHaveCount(1);
  const link = recovery.getByRole("link", { name: "Open saved project", exact: true });
  await link.focus();
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await recovery.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await recovery.evaluate(el => getComputedStyle(el).animationName)).toBe("content-enter");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.screenshot({ path: test.info().outputPath("project-creation-review.png"), fullPage: true });
  await link.press("Enter");
  await expect(page).toHaveURL(`${path}/${lost.id()}`);
  await expect(page.getByRole("heading", { name: "Original saved project", exact: true })).toBeVisible();
  expect(lost.writes()).toBe(2);
});

test("an uncommitted failed creation retains its key while a new form gets a separate intent", async ({ page, baseURL }) => {
  const { workspace, path, api } = await seed(page, baseURL!);
  await page.goto(path);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const form = page.locator(".project-form");
  await form.getByLabel("Project name", { exact: true }).fill("Failed before commit");
  const lost = await loseFirstConfirmation(page, api, false);
  await form.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(form.getByRole("alert")).toBeFocused();
  await form.getByLabel("Project name", { exact: true }).fill("Revised before commit");
  await form.getByRole("button", { name: "Retry creation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Revised before commit", exact: true })).toBeVisible();
  expect(new Set(lost.keys).size).toBe(1);
  await page.getByRole("link", { name: "Back to projects", exact: true }).click();
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await form.getByLabel("Project name", { exact: true }).fill("A separate project");
  await form.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(page.getByRole("heading", { name: "A separate project", exact: true })).toBeVisible();
  expect(lost.keys[2]).not.toBe(lost.keys[0]);
  expect((await stored(workspace.id)).map(project => project.name).sort()).toEqual(["A separate project", "Revised before commit"]);
});
