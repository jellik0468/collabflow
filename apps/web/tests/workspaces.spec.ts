import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("manages workspaces, projects and tasks across reloads", async ({ page, baseURL, isMobile }) => {
  // This cross-feature journey includes reloads, peer pages and live updates.
  // Allow a larger total budget without relaxing individual assertions.
  test.slow();
  const response = await page.request.post("/api/auth/register", {
    headers: { Origin: baseURL! },
    data: { name: "Workspace Tester", email: `${randomUUID()}@example.test`, password: "browser-test-password" },
  });
  expect(response.status()).toBe(201);
  await page.goto("/app");
  const menu = page.getByRole("button", { name: "Open menu" });
  if (isMobile) await menu.click();

  const switcher = page.getByRole("combobox", { name: "Workspace" });
  await expect(switcher.locator("option:checked")).toHaveText("Choose a workspace");
  for (const name of ["Product", "Operations"]) {
    await page.getByRole("button", { name: "New workspace" }).click();
    await page.getByRole("textbox", { name: "Workspace name" }).fill(name);
    await page.getByRole("region", { name: "Workspace management" }).getByRole("button", { name: "Create workspace" }).click();
    await expect(switcher.locator("option:checked")).toHaveText(name);
  }

  await switcher.selectOption({ label: "Product" });
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill("Product Studio");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(switcher.locator("option:checked")).toHaveText("Product Studio");

  if (isMobile) await page.getByRole("button", { name: "Close menu" }).click();
  await expect(page.getByRole("heading", { name: "Product Studio" })).toBeVisible();
  await expect(page.getByText("No projects in this workspace yet.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Total tasks", exact: true }).getByText("0", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Product Studio" })).toBeVisible();
  if (isMobile) await menu.click();
  await switcher.selectOption({ label: "Operations" });
  await expect(switcher.locator("option:checked")).toHaveText("Operations");

  if (isMobile) await page.getByRole("button", { name: "Close menu" }).click();
  await page.getByRole("link", { name: "Open projects", exact: true }).click();
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Release planning");
  await page.getByLabel(/Description/).fill("Coordinate the release checklist.");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Release planning" })).toBeVisible();
  const projectUrl = page.url();
  await page.getByRole("button", { name: "Edit project" }).click();
  await page.getByLabel("Project name").fill("Release readiness");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { name: "Release readiness" })).toBeVisible();

  if (isMobile) await menu.click();
  await switcher.selectOption({ label: "Product Studio" });
  if (isMobile) await page.getByRole("button", { name: "Close menu" }).click();
  await expect(page.getByText("No projects in this workspace yet.")).toBeVisible();
  await page.goto(projectUrl);
  await expect(page.getByRole("heading", { name: "Release readiness" })).toBeVisible();
  await expect(page.getByText("Coordinate the release checklist.")).toBeVisible();
  await page.getByRole("button", { name: "New task" }).click();
  const taskPanel = page.getByRole("dialog");
  await taskPanel.getByLabel("Task title").fill("Verify rollout");
  await taskPanel.getByLabel("Description").fill("Check the deployment checklist.");
  await taskPanel.getByLabel("Status").selectOption("IN_PROGRESS");
  await taskPanel.getByLabel("Priority").selectOption("HIGH");
  await taskPanel.getByLabel("Assignee").selectOption({ label: "Workspace Tester" });
  await taskPanel.getByLabel("Due date").fill("2026-12-01");
  await taskPanel.getByRole("button", { name: "Create task" }).click();
  await expect(page).toHaveURL(/task=[a-f0-9-]+$/);
  await expect(taskPanel.getByRole("heading", { name: "Verify rollout" })).toBeVisible();
  const dimensions = await taskPanel.evaluate(el => ({ panel: el.clientWidth, viewport: window.innerWidth }));
  expect(dimensions.panel).toBe(isMobile ? dimensions.viewport : 480);
  await page.reload();
  await expect(taskPanel.getByText("Check the deployment checklist.")).toBeVisible();
  await expect(taskPanel.getByText("1 Dec 2026")).toBeVisible();
  await expect(taskPanel.getByText("Workspace Tester")).toBeVisible();
  const commentPeer = await page.context().newPage();
  await commentPeer.goto(page.url());
  await expect(commentPeer.getByRole("dialog").getByText("No comments yet.", { exact: true })).toBeVisible();
  await taskPanel.getByLabel("Add a comment").fill("Ready for review <script>test</script>");
  await taskPanel.getByRole("button", { name: "Post comment" }).click();
  await expect(taskPanel.getByText("Ready for review <script>test</script>", { exact: true })).toBeVisible();
  await expect(commentPeer.getByRole("dialog").getByText("Ready for review <script>test</script>", { exact: true })).toBeVisible();
  await page.reload();
  await expect(taskPanel.getByText("Ready for review <script>test</script>", { exact: true })).toBeVisible();
  await taskPanel.getByRole("button", { name: "Delete comment", exact: true }).click();
  await taskPanel.getByRole("button", { name: "Confirm comment deletion" }).click();
  await expect(commentPeer.getByRole("dialog").getByText("No comments yet.", { exact: true })).toBeVisible();
  await commentPeer.close();
  const sharedTaskUrl = page.url();
  const overview = await page.context().newPage();
  await overview.goto("/app");
  if (isMobile) await overview.getByRole("button", { name: "Open menu" }).click();
  await overview.getByRole("combobox", { name: "Workspace" }).selectOption({ label: "Operations" });
  if (isMobile) await overview.getByRole("button", { name: "Close menu" }).click();
  await expect(overview.getByRole("region", { name: "Total tasks", exact: true }).getByText("1", { exact: true })).toBeVisible();
  await expect(overview.getByRole("region", { name: "Completed", exact: true }).getByText("0", { exact: true })).toBeVisible();
  await overview.getByRole("region", { name: "Assigned tasks" }).getByRole("link", { name: /Verify rollout/ }).click();
  await expect(overview).toHaveURL(sharedTaskUrl);
  await expect(overview.getByRole("dialog")).toBeVisible();
  await overview.close();
  await taskPanel.getByRole("button", { name: "Edit task" }).click();
  await taskPanel.getByLabel("Status").selectOption("DONE");
  const activeTaskUrl = new URL(page.url());
  const apiProjectPath = activeTaskUrl.pathname.replace("/app/workspaces/", "/api/workspaces/");
  const concurrent = await page.request.patch(`${apiProjectPath}/tasks/${activeTaskUrl.searchParams.get("task")}/status`, {
    headers: { Origin: baseURL! }, data: { status: "TODO" },
  });
  expect(concurrent.status()).toBe(200);
  await taskPanel.getByRole("button", { name: "Save task" }).click();
  await expect(taskPanel.getByRole("alert")).toHaveText(/This task changed while you were editing/);
  await expect(taskPanel.getByLabel("Status")).toHaveValue("DONE");
  await taskPanel.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(taskPanel.getByText("To do", { exact: true })).toBeVisible();
  await taskPanel.getByRole("button", { name: "Edit task" }).click();
  await taskPanel.getByLabel("Status").selectOption("DONE");
  await taskPanel.getByRole("button", { name: "Save task" }).click();
  await expect(taskPanel.getByText("Done", { exact: true })).toBeVisible();
  await taskPanel.getByRole("button", { name: "Close task panel" }).click();
  await expect(page.getByText("Live updates connected", { exact: true })).toBeVisible();
  const teammate = await page.context().newPage();
  await teammate.goto(page.url());
  await expect(teammate.getByText("Live updates connected", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  const projectOverview = page.getByRole("region", { name: "Project overview" });
  await expect(projectOverview.getByRole("region", { name: "Total tasks", exact: true }).getByText("1", { exact: true })).toBeVisible();
  await expect(projectOverview.getByText("100% complete", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Overview", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Board", exact: true }).click();
  if (isMobile) await page.getByRole("button", { name: "Search workspace", exact: true }).click();
  else await page.keyboard.press("Control+k");
  const searchDialog = page.getByRole("dialog", { name: "Search Operations" });
  await expect(searchDialog).toBeVisible();
  await searchDialog.getByLabel("Search projects and tasks").fill("verify");
  await searchDialog.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Search", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Task search results" })).toBeVisible();
  await page.screenshot({ path: `/tmp/collabflow-search-${isMobile ? "mobile" : "desktop"}.png`, fullPage: true });
  await page.getByRole("region", { name: "Task search results" }).getByRole("link", { name: /Verify rollout/ }).click();
  await expect(taskPanel.getByRole("heading", { name: "Verify rollout" })).toBeVisible();
  await taskPanel.getByRole("button", { name: "Close task panel" }).click();
  const done = page.getByRole("region", { name: "Done column" });
  const todo = page.getByRole("region", { name: "To do column" });
  const taskLink = page.getByRole("link", { name: /Verify rollout/ });
  const status = page.getByRole("combobox", { name: "Status for Verify rollout" });
  await expect(done.getByRole("link", { name: /Verify rollout/ })).toBeVisible();
  if (isMobile) await status.selectOption("TODO");
  else {
    // Keep both endpoints visible before pressing the pointer: scrolling the
    // destination during the gesture can prevent Chromium from starting a drag.
    await page.locator(".project-board").evaluate(element => element.scrollIntoView({ block: "center", inline: "nearest" }));
    const [moveResponse] = await Promise.all([
      page.waitForResponse(response => response.request().method() === "PATCH"
        && response.url().endsWith(`/tasks/${activeTaskUrl.searchParams.get("task")}/status`), { timeout: 5000 }),
      taskLink.dragTo(todo, { sourcePosition: { x: 20, y: 10 }, targetPosition: { x: 20, y: 70 } }),
    ]);
    expect(moveResponse.status()).toBe(200);
  }
  await expect(todo.getByRole("link", { name: /Verify rollout/ })).toBeVisible();
  await expect(teammate.getByRole("region", { name: "To do column" }).getByRole("link", { name: /Verify rollout/ })).toBeVisible();
  await teammate.close();
  await page.reload();
  await expect(todo.getByRole("link", { name: /Verify rollout/ })).toBeVisible();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(page.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");
  await status.selectOption("IN_PROGRESS");
  await expect(taskLink).toContainText("In progress");
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(page.getByRole("region", { name: "In progress column" }).getByRole("link", { name: /Verify rollout/ })).toBeVisible();
  await page.getByRole("link", { name: /Verify rollout/ }).click();
  await taskPanel.getByRole("button", { name: "Delete task" }).click();
  await taskPanel.getByRole("button", { name: "Confirm delete" }).click();
  await expect(taskPanel).toHaveCount(0);
  await expect(page.getByText("No tasks in this project yet.")).toBeVisible();

  await page.getByRole("button", { name: "Archive project" }).click();
  await page.getByRole("button", { name: "Confirm archive" }).click();
  await expect(page.getByText("No active projects in this workspace.")).toBeVisible();
  await page.getByText("Archived projects (1)", { exact: true }).click();
  await page.getByRole("link", { name: /Release readiness/ }).click();
  await expect(page.getByText("Archived project", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit project" })).toHaveCount(0);
});
