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
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Client launch", description: "Original description" } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { workspace, project, path: `/app/workspaces/${workspace.id}/projects`, api: `**/api/workspaces/${workspace.id}/projects` };
  } finally { await prisma.$disconnect(); }
}

async function failFirstWrite(page: Page, url: string, method: string) {
  let writes = 0;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(url, async route => {
    if (route.request().method() !== method) { await route.continue(); return; }
    if (++writes === 1) {
      await gate;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Temporarily unavailable. Your draft is still here." }) });
    } else await route.continue();
  });
  return { release: () => release(), count: () => writes };
}

test("project creation recovers from a failed save with visible, focused feedback", async ({ page, baseURL, isMobile }) => {
  const { path, api } = await seed(page, baseURL!);
  if (isMobile) await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  await page.goto(path);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const form = page.locator(".project-form");
  const name = form.getByRole("textbox", { name: "Project name", exact: true });
  await expect(name).toBeFocused();
  await name.fill("   ");
  await form.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toHaveAccessibleDescription("Enter a project name.");
  await name.fill("Studio refresh");
  await expect(form.getByRole("alert")).toHaveCount(0);
  await form.getByRole("textbox", { name: /Description/ }).fill("A retained project description.");
  const failure = await failFirstWrite(page, api, "POST");
  await form.getByRole("button", { name: "Create project", exact: true }).click();
  const saving = form.getByRole("button", { name: "Saving…", exact: true });
  await expect(saving).toBeFocused();
  await expect(saving).toBeDisabled();
  await expect(form).toHaveAttribute("aria-busy", "true");
  await saving.press("Enter");
  await expect.poll(failure.count).toBe(1);
  failure.release();
  const error = form.getByRole("alert");
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport();
  await expect(form).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
  await expect(name).toHaveValue("Studio refresh");
  await expect(form.getByRole("textbox", { name: /Description/ })).toHaveValue("A retained project description.");
  await page.screenshot({ path: test.info().outputPath("project-error.png"), fullPage: true });
  await page.keyboard.press("Tab");
  await expect(name).toBeFocused();
  await form.getByRole("button", { name: "Retry creation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Studio refresh", exact: true })).toBeVisible();
  expect(failure.count()).toBe(2);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Studio refresh", exact: true })).toBeVisible();
});

test("project cancel and successful edit restore the matching action", async ({ page, baseURL }) => {
  const { path, project } = await seed(page, baseURL!);
  await page.goto(path);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.locator(".project-form").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("button", { name: "New project", exact: true })).toBeFocused();
  await page.getByRole("link", { name: /Client launch/ }).click();
  const edit = page.getByRole("button", { name: "Edit project", exact: true });
  await edit.click();
  const form = page.locator(".project-form");
  const name = form.getByRole("textbox", { name: "Project name", exact: true });
  await expect(name).toBeFocused();
  await name.fill("Discard this");
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(name).toHaveValue(project.name);
  await name.fill("Updated launch");
  await form.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(edit).toBeFocused();
  await expect(page.getByText("Project updated.", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Updated launch", exact: true })).toBeVisible();
});

test("workspace create and rename preserve drafts, validate and restore keyboard focus", async ({ page, baseURL, isMobile }) => {
  const { workspace } = await seed(page, baseURL!);
  await page.goto("/app");
  if (isMobile) await page.getByRole("button", { name: "Open menu", exact: true }).click();
  const management = page.getByRole("region", { name: "Workspace management", exact: true });
  const create = management.getByRole("button", { name: "New workspace", exact: true });
  await create.click();
  const name = management.getByRole("textbox", { name: "Workspace name", exact: true });
  await expect(name).toBeFocused();
  await name.fill("   ");
  await management.getByRole("button", { name: "Create workspace", exact: true }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toHaveAccessibleDescription("Enter a workspace name.");
  await name.fill("Operations");
  await expect(management.getByRole("alert")).toHaveCount(0);
  const failure = await failFirstWrite(page, "**/api/workspaces", "POST");
  await management.getByRole("button", { name: "Create workspace", exact: true }).click();
  const saving = management.getByRole("button", { name: "Saving…", exact: true });
  await expect(saving).toBeFocused();
  await expect(saving).toBeDisabled();
  await saving.press("Enter");
  await expect.poll(failure.count).toBe(1);
  failure.release();
  await expect(management.getByRole("alert")).toBeFocused();
  await expect(management.getByRole("alert")).toBeInViewport();
  await expect(name).toHaveValue("Operations");
  await page.screenshot({ path: test.info().outputPath("workspace-error.png") });
  await expect(management.getByRole("region", { name: "Workspace creation recovery" })).toContainText("Retry to confirm the same workspace.");
  await management.getByRole("button", { name: "Retry creation", exact: true }).click();
  await expect(create).toBeFocused();
  await expect(management.getByRole("combobox", { name: "Workspace", exact: true })).not.toHaveValue(workspace.id);
  await expect(management.getByText("Workspace created.", { exact: true })).toBeVisible();
  const rename = management.getByRole("button", { name: "Rename", exact: true });
  await rename.click();
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("Operations");
  await name.fill("Discarded rename");
  await management.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(rename).toBeFocused();
  await rename.click();
  await expect(name).toHaveValue("Operations");
  const renameFailure = await failFirstWrite(page, "**/api/workspaces/*", "PATCH");
  await name.fill("Operations studio");
  await management.getByRole("button", { name: "Save name", exact: true }).click();
  renameFailure.release();
  await expect(management.getByRole("alert")).toBeFocused();
  await expect(name).toHaveValue("Operations studio");
  await management.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(rename).toBeFocused();
  await expect(management.getByText("Workspace renamed.", { exact: true })).toBeVisible();
  await page.reload();
  if (isMobile) await page.getByRole("button", { name: "Open menu", exact: true }).click();
  await expect(management.getByRole("combobox", { name: "Workspace", exact: true }).locator("option:checked")).toHaveText("Operations studio");
  // Switching retains the existing workspace and keeps navigation usable.
  await management.getByRole("combobox", { name: "Workspace", exact: true }).selectOption(workspace.id);
  await expect(management.getByRole("combobox", { name: "Workspace", exact: true })).toHaveValue(workspace.id);
});
