import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seedSession(page: Page, origin: string) {
  // Form tests seed a session to leave authentication rate-limit coverage unchanged.
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Form Tester", email: `${randomUUID()}@example.test`, passwordHash: await bcrypt.hash("browser-test-password", 12) } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Feedback studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Feedback review" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review form feedback" } });
    await prisma.comment.create({ data: { taskId: task.id, authorId: user.id, body: "Existing conversation stays visible." } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { workspace, project, task };
  } finally { await prisma.$disconnect(); }
}

test("comment drafts survive failures and confirmed writes remain visible during refresh errors", async ({ page, baseURL, isMobile }) => {
  const { workspace, project, task } = await seedSession(page, baseURL!);
  if (isMobile) await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/app/workspaces/${workspace.id}/projects/${project.id}?task=${task.id}`);
  const comments = page.getByRole("region", { name: "Comments", exact: true });
  await expect(comments.getByText("Existing conversation stays visible.", { exact: true })).toBeVisible();
  const draft = comments.getByLabel("Add a comment");
  const submit = comments.getByRole("button", { name: "Post comment", exact: true });
  await submit.click();
  await expect(draft).toBeFocused();
  expect(await draft.evaluate(el => (el as HTMLTextAreaElement).validity.valueMissing)).toBe(true);
  await draft.fill("   ");
  await submit.click();
  await expect(draft).toHaveAttribute("aria-invalid", "true");
  await expect(comments.getByRole("alert")).toHaveText("Enter a comment.");
  await draft.fill("x".repeat(2000));
  await expect(comments.getByText(/2,000 \/ 2,000 characters/)).toBeVisible();
  const body = "Keep this draft after a failed post.\n\nThen confirm the saved comment.";
  await draft.fill(body);
  let posts = 0;
  let failReads = false;
  let finishPost: () => void = () => {};
  const postGate = new Promise<void>(resolve => { finishPost = resolve; });
  await page.route("**/tasks/*/comments", async route => {
    if (route.request().method() === "POST") {
      if (++posts === 1) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Unable to post. Try again." }) });
      else { await postGate; await route.continue(); }
    } else if (failReads) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else await route.continue();
  });
  await submit.click();
  await expect(comments.getByRole("alert")).toHaveText("Unable to post. Try again.");
  await expect(draft).toHaveValue(body);
  await submit.click();
  await expect(comments.getByRole("button", { name: "Posting…", exact: true })).toBeDisabled();
  await expect(comments.locator("form")).toHaveAttribute("aria-busy", "true");
  failReads = true;
  finishPost();
  await expect(comments.getByText("Comment added.", { exact: true })).toBeVisible();
  await expect(comments.getByText(body, { exact: true })).toBeVisible();
  await expect(comments.getByRole("alert")).toHaveText("Could not load comments.");
  await expect(draft).toHaveValue("");
  await expect(draft).toBeFocused();
  await draft.fill("Next draft stays while comments refresh.");
  await page.screenshot({ path: test.info().outputPath("comment-recovery.png") });
  failReads = false;
  await comments.getByRole("button", { name: "Retry comments", exact: true }).click();
  await expect(comments.getByRole("alert")).toHaveCount(0);
  await expect(draft).toHaveValue("Next draft stays while comments refresh.");
  const posted = comments.locator("li").filter({ hasText: body });
  await posted.getByRole("button", { name: "Delete comment", exact: true }).click();
  await posted.getByRole("button", { name: "Confirm comment deletion", exact: true }).click();
  await expect(comments.getByText("Comment deleted.", { exact: true })).toBeVisible();
  await expect(posted).toHaveCount(0);
  await expect(draft).toHaveValue("Next draft stays while comments refresh.");
  expect(await page.getByRole("dialog").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("invitation errors retain the email and successful local delivery restores focus", async ({ page, baseURL, isMobile }) => {
  const { workspace } = await seedSession(page, baseURL!);
  if (isMobile) await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/app/settings");
  await page.getByRole("combobox", { name: "Theme" }).selectOption("dark");
  await page.goto("/app/members");
  const form = page.locator(".invitation-form");
  const email = form.getByLabel("Email address");
  const recipient = `${randomUUID()}@example.test`;
  let attempts = 0;
  let finishInvite: () => void = () => {};
  const inviteGate = new Promise<void>(resolve => { finishInvite = resolve; });
  await page.route(`**/api/workspaces/${workspace.id}/invitations`, async route => {
    if (++attempts === 1) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Email delivery unavailable. Please retry." }) });
    else { await inviteGate; await route.continue(); }
  });
  await email.fill("invalid-email");
  await form.getByRole("button", { name: "Send invitation", exact: true }).click();
  expect(await email.evaluate(el => (el as HTMLInputElement).validity.valid)).toBe(false);
  expect(attempts).toBe(0);
  await email.fill(recipient);
  await form.getByRole("button", { name: "Send invitation", exact: true }).click();
  await expect(form.getByRole("alert")).toHaveText("Email delivery unavailable. Please retry.");
  await expect(email).toHaveValue(recipient);
  await form.getByRole("button", { name: "Send invitation", exact: true }).click();
  await expect(form.getByRole("button", { name: "Sending…", exact: true })).toBeDisabled();
  await expect(form).toHaveAttribute("aria-busy", "true");
  finishInvite();
  await expect(form.getByRole("status")).toHaveText("Invitation sent.");
  await expect(email).toHaveValue("");
  await expect(email).toBeFocused();
  expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("invitation-success-dark.png"), fullPage: true });
});
