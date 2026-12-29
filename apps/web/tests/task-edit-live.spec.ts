import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import { seedSession } from "./fixtures/session";

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

async function seed(page: Page, origin: string, mobile: boolean) {
  const user = await seedSession(page, origin, "Draft Reviewer");
  const prisma = new PrismaClient();
  try {
    const workspace = await prisma.workspace.create({ data: { name: "Editing studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Collaborative launch" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review delivery", description: "Original description", assigneeId: user.id, dueDate: new Date("2027-01-15T00:00:00Z") } });
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { user, task, path: `/app/workspaces/${workspace.id}/projects/${project.id}`, api: `/api/workspaces/${workspace.id}/projects/${project.id}/tasks` };
  } finally { await prisma.$disconnect(); }
}

test("editing preserves every draft field and offers an accessible review of the latest version", async ({ page, baseURL, isMobile }) => {
  const { user, task, path, api } = await seed(page, baseURL!, isMobile);
  await page.goto(`${path}?view=list&task=${task.id}`);
  let panel = page.getByRole("dialog", { name: task.title, exact: true });
  await expect(page.getByText("Live updates connected", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  const title = page.getByRole("textbox", { name: "Task title", exact: true });
  const description = page.getByRole("textbox", { name: "Description", exact: true });
  await title.fill("My retained title");
  await description.fill("My retained description");
  const remoteTitle = "LatestProjectTask".repeat(5);
  const remoteDescription = `Latest saved notes. https://example.test/${"delivery-path".repeat(20)}`;
  const response = await page.request.patch(`${api}/${task.id}`, { headers: { Origin: baseURL! }, data: {
    title: remoteTitle, description: remoteDescription, status: "DONE", priority: "HIGH", assigneeId: null, dueDate: "2027-03-01", expectedVersion: task.version,
  } });
  expect(response.status()).toBe(200);
  panel = page.getByRole("dialog", { name: remoteTitle, exact: true });
  await expect(panel).toBeVisible();
  await expect(title).toHaveValue("My retained title");
  await expect(description).toHaveValue("My retained description");
  await expect(panel.getByRole("combobox", { name: "Status", exact: true })).toHaveValue("TODO");
  await expect(panel.getByRole("combobox", { name: "Priority", exact: true })).toHaveValue("MEDIUM");
  await expect(panel.getByRole("combobox", { name: "Assignee", exact: true })).toHaveValue(user.id);
  await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("2027-01-15");
  await expect(description).toBeFocused();
  const update = panel.getByRole("region", { name: "Task updated during editing", exact: true });
  await expect(update).toBeVisible();
  const review = update.getByText("Review latest saved version", { exact: true });
  await review.focus(); await page.keyboard.press("Enter");
  await expect(update.getByText(remoteTitle, { exact: true })).toBeVisible();
  await expect(update.getByText(remoteDescription, { exact: true })).toBeVisible();
  await expect(update.getByText("Done", { exact: true })).toBeVisible();
  await expect(update.getByText("High", { exact: true })).toBeVisible();
  await expect(update.getByText("Unassigned", { exact: true })).toBeVisible();
  await expect(update.getByText("1 Mar 2027", { exact: true })).toBeVisible();
  expect(await update.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await update.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await update.screenshot({ path: test.info().outputPath("task-latest-review.png") });
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveText(/This task changed while you were editing/);
  await expect(panel.getByRole("alert")).toBeFocused();
  await expect(title).toHaveValue("My retained title");
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Edit task", exact: true })).toBeFocused();
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  await expect(title).toHaveValue(remoteTitle);
  await expect(panel.getByRole("combobox", { name: "Status", exact: true })).toHaveValue("DONE");
  await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("2027-03-01");
  await expect(panel.getByRole("region", { name: "Task updated during editing", exact: true })).toHaveCount(0);
  await title.fill("Reviewed and merged title");
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Reviewed and merged title", exact: true }).getByText("Task saved.", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Reviewed and merged title", exact: true })).toBeVisible();
});

test("a delayed edit response preserves newer live metadata and a separate comment draft", async ({ page, baseURL, isMobile }) => {
  const { task, path, api } = await seed(page, baseURL!, isMobile);
  await page.goto(`${path}?view=list&task=${task.id}`);
  const panel = page.getByRole("dialog");
  await expect(page.getByText("Live updates connected", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  await panel.getByRole("textbox", { name: "Task title", exact: true }).fill("Saved delivery title");
  const held = gate();
  await page.route(`**${api}/${task.id}`, async route => {
    const response = await route.fetch(); await held.promise; await route.fulfill({ response });
  });
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Saved delivery title", exact: true })).toBeVisible();
  const comment = panel.getByRole("textbox", { name: "Add a comment", exact: true });
  await comment.fill("Separate comment draft remains here");
  expect((await page.request.patch(`${api}/${task.id}/status`, { headers: { Origin: baseURL! }, data: { status: "DONE" } })).status()).toBe(200);
  const card = page.locator(".board-card").filter({ hasText: "Saved delivery title" });
  await expect(card.locator(".task-status-label")).toHaveText("Done");
  held.release();
  await expect(panel.getByText("Task saved.", { exact: true })).toBeVisible();
  await expect(panel.locator(".task-metadata").getByText("Done", { exact: true })).toBeVisible();
  await expect(comment).toBeFocused();
  await expect(comment).toHaveValue("Separate comment draft remains here");
  await page.reload();
  await expect(panel.locator(".task-metadata").getByText("Done", { exact: true })).toBeVisible();
});

test("a create response reuses the task already delivered by live updates", async ({ page, baseURL, isMobile }) => {
  const { path, api } = await seed(page, baseURL!, isMobile);
  await page.goto(`${path}?view=list&newTask=1`);
  const panel = page.getByRole("dialog", { name: "New task", exact: true });
  await expect(page.getByText("Live updates connected", { exact: true })).toBeVisible();
  await panel.getByRole("textbox", { name: "Task title", exact: true }).fill("Created with live delivery");
  const held = gate();
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    const response = await route.fetch(); await held.promise; await route.fulfill({ response });
  });
  await panel.getByRole("button", { name: "Create task", exact: true }).click();
  const card = page.locator(".board-card").filter({ hasText: "Created with live delivery" });
  await expect(card).toHaveCount(1);
  held.release();
  await expect(page.getByRole("dialog", { name: "Created with live delivery", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/task=/);
  await expect(card).toHaveCount(1);
  const response = await page.request.get(api);
  const { tasks } = await response.json();
  expect(tasks.filter((task: { title: string }) => task.title === "Created with live delivery")).toHaveLength(1);
  await page.reload(); await expect(card).toHaveCount(1);
});

test("a conflict refreshes saved metadata even when live updates are disconnected", async ({ page, baseURL, isMobile }) => {
  const { task, path, api } = await seed(page, baseURL!, isMobile);
  await page.route("**/socket.io/**", route => route.abort());
  await page.goto(`${path}?view=list&task=${task.id}`);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  await expect(page.getByText("Live updates disconnected. Reconnecting…", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  const title = panel.getByRole("textbox", { name: "Task title", exact: true });
  await title.fill("Draft retained while disconnected");
  expect((await page.request.patch(`${api}/${task.id}/status`, { headers: { Origin: baseURL! }, data: { status: "DONE" } })).status()).toBe(200);
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveText(/This task changed while you were editing/);
  const review = panel.getByRole("region", { name: "Task updated during editing", exact: true });
  await expect(review).toBeVisible();
  await expect(title).toHaveValue("Draft retained while disconnected");
  await review.getByText("Review latest saved version", { exact: true }).click();
  await expect(review.getByText("Done", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await panel.getByRole("button", { name: "Edit task", exact: true }).click();
  await expect(panel.getByRole("combobox", { name: "Status", exact: true })).toHaveValue("DONE");
  await title.fill("Recovered edit without live updates");
  await panel.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Recovered edit without live updates", exact: true }).getByText("Task saved.", { exact: true })).toBeVisible();
});
