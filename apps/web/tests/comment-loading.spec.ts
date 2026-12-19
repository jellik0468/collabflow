import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string, count: number) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Conversation Reader", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Review studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Client launch" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review conversation" } });
    const comments = Array.from({ length: count }, (_, index) => ({ id: randomUUID(), authorId: user.id, taskId: task.id, body: `Conversation note ${String(index + 1).padStart(3, "0")}`, createdAt: new Date(Date.UTC(2026, 0, 1) + index * 1000) }));
    if (comments.length) await prisma.comment.createMany({ data: comments });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { comments, task, path: `/app/workspaces/${workspace.id}/projects/${project.id}?task=${task.id}`, api: `/api/workspaces/${workspace.id}/projects/${project.id}/tasks/${task.id}/comments` };
  } finally { await prisma.$disconnect(); }
}

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

test("initial comment failure retries with stable focus and preserves a draft into the empty state", async ({ page, baseURL, isMobile }) => {
  const { path, api, task } = await seed(page, baseURL!, 0);
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  }
  let reads = 0;
  let failReads = true;
  const retry = gate();
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "GET") { await route.continue(); return; }
    reads++;
    if (failReads) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Temporarily unavailable." }) });
    else { await retry.promise; await route.continue(); }
  });
  await page.goto(path);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  const comments = panel.getByRole("region", { name: "Comments", exact: true });
  await expect(comments.getByRole("alert")).toHaveText("Could not load comments.");
  const draft = comments.getByRole("textbox", { name: "Add a comment", exact: true });
  await draft.fill("Keep my initial draft.");
  failReads = false;
  const beforeRetry = reads;
  await comments.getByRole("button", { name: "Retry comments", exact: true }).click();
  const busy = comments.getByRole("button", { name: "Retrying comments…", exact: true });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  await expect(comments.getByRole("status")).toHaveText("Loading comments…");
  await busy.press("Enter");
  await expect.poll(() => reads).toBe(beforeRetry + 1);
  await page.screenshot({ path: test.info().outputPath("comment-retry.png") });
  retry.release();
  await expect(comments.getByText("No comments yet.", { exact: true })).toBeVisible();
  await expect(comments.getByText("0 comments loaded", { exact: true })).toBeVisible();
  await expect(comments.getByRole("heading", { name: "Comments", exact: true })).toBeFocused();
  await expect(draft).toHaveValue("Keep my initial draft.");
  await expect(comments.getByRole("alert")).toHaveCount(0);
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("older comment failure retries the same page and the final page focuses newly loaded conversation", async ({ page, baseURL }) => {
  const { path, api, comments: seeded, task } = await seed(page, baseURL!, 105);
  await page.goto(path);
  const panel = page.getByRole("dialog", { name: task.title, exact: true });
  const comments = panel.getByRole("region", { name: "Comments", exact: true });
  await expect(comments.getByText("50 comments loaded", { exact: true })).toBeVisible();
  const draft = comments.getByRole("textbox", { name: "Add a comment", exact: true });
  await draft.fill("Retain this while reading older notes.");
  let olderReads = 0;
  const failure = gate();
  await page.route(`**${api}?before=*`, async route => {
    if (++olderReads === 1) {
      await failure.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Older comments unavailable." }) });
    } else await route.continue();
  });
  await comments.getByRole("button", { name: "Load older comments", exact: true }).click();
  const busy = comments.getByRole("button", { name: "Loading conversation…", exact: true });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  await expect(comments.locator(".comment-conversation")).toHaveAttribute("aria-busy", "true");
  await expect(comments.locator("[data-comment-id]")).toHaveCount(50);
  await busy.press("Enter");
  await expect.poll(() => olderReads).toBe(1);
  failure.release();
  await expect(comments.getByRole("alert")).toHaveText("Could not load comments.");
  const older = comments.getByRole("button", { name: "Load older comments", exact: true });
  await expect(older).toBeFocused();
  await expect(draft).toHaveValue("Retain this while reading older notes.");
  await older.click();
  await expect(comments.getByText("100 comments loaded", { exact: true })).toBeVisible();
  await expect(comments.locator(`[data-comment-id="${seeded[5].id}"]`)).toBeFocused();
  expect(olderReads).toBe(2);
  await expect(comments.getByRole("alert")).toHaveCount(0);
  await older.click();
  await expect(comments.getByText("105 comments loaded", { exact: true })).toBeVisible();
  await expect(older).toHaveCount(0);
  const first = comments.locator(`[data-comment-id="${seeded[0].id}"]`);
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport();
  const firstBox = await first.boundingBox();
  const headerBox = await panel.locator(".task-dialog-header").boundingBox();
  expect(firstBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height);
  await expect(draft).toHaveValue("Retain this while reading older notes.");
  expect(await comments.locator(".comment-body").allTextContents()).toEqual(seeded.map(comment => comment.body));
  await page.screenshot({ path: test.info().outputPath("older-comments.png") });
});

test("failed live refresh retains the conversation and retry does not interrupt an active draft", async ({ page, baseURL }) => {
  const { path, api, task } = await seed(page, baseURL!, 3);
  await page.goto(path);
  await expect(page.getByText("Live updates connected", { exact: true })).toBeVisible();
  const comments = page.getByRole("dialog", { name: task.title, exact: true }).getByRole("region", { name: "Comments", exact: true });
  await expect(comments.getByText("3 comments loaded", { exact: true })).toBeVisible();
  const draft = comments.getByRole("textbox", { name: "Add a comment", exact: true });
  await draft.fill("An independent draft.");
  let failReads = true;
  const retry = gate();
  await page.route(`**${api}`, async route => {
    if (route.request().method() !== "GET") { await route.continue(); return; }
    if (failReads) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Refresh failed." }) });
    else { await retry.promise; await route.continue(); }
  });
  expect((await page.request.post(api, { headers: { Origin: baseURL! }, data: { body: "A live teammate note." } })).status()).toBe(201);
  await expect(comments.getByRole("alert")).toHaveText("Could not load comments.");
  await expect(comments.locator("[data-comment-id]")).toHaveCount(3);
  await expect(draft).toBeFocused();
  failReads = false;
  await comments.getByRole("button", { name: "Retry comments", exact: true }).click();
  await expect(comments.getByRole("button", { name: "Retrying comments…", exact: true })).toBeFocused();
  await expect(comments.getByRole("status")).toHaveText("Updating conversation…");
  await draft.fill("Continue typing during the retry.");
  retry.release();
  await expect(comments.getByText("4 comments loaded", { exact: true })).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Continue typing during the retry.");
  expect((await page.request.post(api, { headers: { Origin: baseURL! }, data: { body: "Another live note." } })).status()).toBe(201);
  await expect(comments.getByText("5 comments loaded", { exact: true })).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Continue typing during the retry.");
});
