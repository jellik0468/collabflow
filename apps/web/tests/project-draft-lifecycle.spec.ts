import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Project Owner", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Design studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Client launch", description: "Original description" } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { workspace, project, path: `/app/workspaces/${workspace.id}/projects`, api: `/api/workspaces/${workspace.id}/projects` };
  } finally { await prisma.$disconnect(); }
}

async function holdFirstSave(page: Page, endpoint: string, method: string) {
  let release = () => {};
  let resolveSaved!: (value: { id: string; name: string }) => void;
  const saved = new Promise<{ id: string; name: string }>(resolve => { resolveSaved = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  let aborted = false;
  page.on("requestfailed", request => {
    if (request.method() === method && new URL(request.url()).pathname === endpoint) aborted = true;
  });
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== method || held) { await route.continue(); return; }
    held = true;
    const response = await route.fetch();
    expect(response.status()).toBe(method === "POST" ? 201 : 200);
    resolveSaved((await response.json()).project);
    await gate;
    await route.fulfill({ response }).catch(() => {}); // The abandoned browser wait can already be aborted.
  });
  return { saved, release: () => release(), aborted: () => aborted };
}

test("a late creation confirmation cannot redirect or close a separately opened project draft", async ({ page, baseURL }) => {
  const { path, api, workspace } = await seed(page, baseURL!);
  await page.goto(path);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const form = page.locator(".project-form");
  await form.getByLabel("Project name", { exact: true }).fill("Saved before leaving");
  const held = await holdFirstSave(page, api, "POST");
  try {
    await form.getByRole("button", { name: "Create project", exact: true }).click();
    const saved = await held.saved;
    await expect(form.getByRole("status")).toHaveText(/Leaving this form does not undo a save/);
    await page.getByRole("link", { name: /Client launch/ }).click();
    await expect.poll(held.aborted).toBe(true);
    await page.getByRole("link", { name: "Back to projects", exact: true }).click();
    await page.getByRole("button", { name: "New project", exact: true }).click();
    await form.getByLabel("Project name", { exact: true }).fill("My separate draft");
    held.release();
    await expect(form.getByLabel("Project name", { exact: true })).toHaveValue("My separate draft");
    await expect(form.getByLabel("Project name", { exact: true })).toBeFocused();
    await expect(page).toHaveURL(path);
    const list = await page.request.get(api);
    const projects = (await list.json()).projects;
    expect(projects.filter((item: { id: string }) => item.id === saved.id)).toHaveLength(1);
    const prisma = new PrismaClient();
    try { expect(await prisma.project.count({ where: { id: saved.id, workspaceId: workspace.id } })).toBe(1); }
    finally { await prisma.$disconnect(); }
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.reload();
    await page.getByRole("link", { name: /Saved before leaving/ }).click();
    await expect(page.getByRole("heading", { name: "Saved before leaving", exact: true })).toBeVisible();
  } finally { held.release(); }
});

test("an abandoned edit response cannot replace the newer saved project metadata", async ({ page, baseURL }) => {
  const { path, api, project } = await seed(page, baseURL!);
  await page.goto(`${path}/${project.id}`);
  await page.getByRole("button", { name: "Edit project", exact: true }).click();
  const form = page.locator(".project-form");
  const held = await holdFirstSave(page, `${api}/${project.id}`, "PATCH");
  try {
    await form.getByLabel("Project name", { exact: true }).fill("Earlier saved name");
    await form.getByRole("button", { name: "Save changes", exact: true }).click();
    await held.saved;
    await page.getByRole("link", { name: "Back to projects", exact: true }).click();
    await expect.poll(held.aborted).toBe(true);
    await page.getByRole("button", { name: "Refresh projects", exact: true }).click();
    await page.getByRole("link", { name: /Earlier saved name/ }).click();
    await page.getByRole("button", { name: "Edit project", exact: true }).click();
    await form.getByLabel("Project name", { exact: true }).fill("Latest saved name");
    await form.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Latest saved name", exact: true })).toBeVisible();
    held.release();
    const response = await page.request.get(api);
    expect((await response.json()).projects.find((item: { id: string }) => item.id === project.id).name).toBe("Latest saved name");
    await expect(page.getByRole("heading", { name: "Latest saved name", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Latest saved name", exact: true })).toBeVisible();
  } finally { held.release(); }
});

test("project field guidance follows drafts, retains limits after failure and fits mobile layouts", async ({ page, baseURL, isMobile }) => {
  const { path, api } = await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  await page.goto(path);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const form = page.locator(".project-form");
  const name = form.getByLabel("Project name", { exact: true });
  const description = form.getByLabel(/Description/);
  await expect(name).toHaveAccessibleDescription("0 / 100 characters");
  await name.fill("A".repeat(100));
  await description.fill("Detail. ".repeat(125));
  await expect(name).toHaveAccessibleDescription("100 / 100 characters");
  await expect(description).toHaveAccessibleDescription("1000 / 1000 characters");
  await expect(form.locator('[aria-live="assertive"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Refresh projects", exact: true }).click();
  await expect(page.getByText("Projects are up to date.", { exact: true })).toBeVisible();
  await expect(name).toHaveValue("A".repeat(100));
  await expect(description).toHaveValue("Detail. ".repeat(125));
  await expect(description).toHaveAccessibleDescription("1000 / 1000 characters");
  await page.route(`**${api}`, async route => {
    if (route.request().method() === "POST") await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Project save unavailable." }) });
    else await route.continue();
  });
  await form.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(form.getByRole("alert")).toBeFocused();
  await expect(name).toHaveValue("A".repeat(100));
  await expect(description).toHaveAccessibleDescription("1000 / 1000 characters");
  await expect(form).not.toHaveAttribute("aria-busy", "true");
  await page.screenshot({ path: test.info().outputPath("project-draft-guidance.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await name.fill("   ");
  await form.getByRole("button", { name: "Retry creation", exact: true }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription("Enter a project name.");
  await name.fill("Ready to save");
  await expect(name).toHaveAccessibleDescription("13 / 100 characters");
  await expect(form.getByRole("alert")).toHaveCount(0);
});
