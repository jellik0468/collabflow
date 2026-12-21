import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string, accepting = false) {
  const prisma = new PrismaClient();
  const session = randomBytes(32).toString("base64url");
  const token = randomBytes(32).toString("base64url");
  try {
    const owner = await prisma.user.create({ data: { name: "Invitation Owner", email: `owner-${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    const recipient = await prisma.user.create({ data: { name: "Invited Member", email: `recipient-${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    const workspace = await prisma.workspace.create({ data: { name: "Invitation studio", members: { create: { userId: owner.id, role: "OWNER" } } } });
    const user = accepting ? recipient : owner;
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(session).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    if (accepting) await prisma.invitation.create({ data: { workspaceId: workspace.id, email: recipient.email, tokenHash: createHash("sha256").update(token).digest("hex"), deliveredAt: new Date(), expiresAt: new Date(Date.now() + 86400000) } });
    await page.context().addCookies([{ name: "collabflow_session", value: session, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { workspace, recipient, token, api: `/api/workspaces/${workspace.id}/invitations` };
  } finally { await prisma.$disconnect(); }
}

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

async function mailFor(email: string) {
  const directory = fileURLToPath(new URL("../../../.local-mail/", import.meta.url));
  const messages: { to: string; text: string }[] = [];
  for (const filename of await readdir(directory)) {
    const message = JSON.parse(await readFile(directory + filename, "utf8"));
    if (message.to === email) messages.push(message);
  }
  return messages;
}

test("invitation send validates, retains failed email and retries exactly once with focused feedback", async ({ page, baseURL, isMobile }) => {
  const { workspace, recipient, api } = await seed(page, baseURL!);
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  }
  await page.goto("/app/members");
  const form = page.locator(".invitation-form");
  const email = form.getByRole("textbox", { name: "Email address", exact: true });
  const submit = form.getByRole("button", { name: "Send invitation", exact: true });
  let writes = 0;
  const failure = gate();
  await page.route(`**${api}`, async route => {
    if (++writes === 1) {
      await failure.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Delivery unavailable. Your email is retained." }) });
    } else await route.continue();
  });
  await submit.click();
  await expect(email).toBeFocused();
  expect(await email.evaluate(el => (el as HTMLInputElement).validity.valueMissing)).toBe(true);
  await email.fill("invalid-email");
  await submit.click();
  expect(await email.evaluate(el => (el as HTMLInputElement).validity.typeMismatch)).toBe(true);
  expect(writes).toBe(0);
  await email.fill(recipient.email);
  await submit.click();
  const sending = form.getByRole("button", { name: "Sending…", exact: true });
  await expect(sending).toBeFocused();
  await expect(sending).toBeDisabled();
  await expect(email).toBeDisabled();
  await sending.press("Enter");
  await expect.poll(() => writes).toBe(1);
  failure.release();
  const error = form.getByRole("alert");
  await expect(error).toHaveText("Delivery unavailable. Your email is retained.");
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport();
  await expect(form).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
  await expect(email).toHaveValue(recipient.email);
  expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("invitation-send-error.png") });
  await page.keyboard.press("Tab");
  await expect(email).toBeFocused();
  await submit.click();
  await expect(form.getByRole("status")).toHaveText("Invitation sent.");
  await expect(email).toBeFocused();
  await expect(email).toHaveValue("");
  expect(writes).toBe(2);
  const messages = await mailFor(recipient.email);
  expect(messages).toHaveLength(1);
  expect(messages[0].text).toContain(workspace.name);
  expect(messages[0].text).toContain("/invite#token=");
  const prisma = new PrismaClient();
  try {
    const invitations = await prisma.invitation.findMany({ where: { workspaceId: workspace.id, email: recipient.email } });
    expect(invitations).toHaveLength(1);
    expect(invitations[0].deliveredAt).not.toBeNull();
  } finally { await prisma.$disconnect(); }
});

test("invitation results preserve a separately focused roster refresh control", async ({ page, baseURL }) => {
  const { recipient, api } = await seed(page, baseURL!);
  await page.goto("/app/members");
  const form = page.locator(".invitation-form");
  const email = form.getByRole("textbox", { name: "Email address", exact: true });
  const refresh = page.getByRole("button", { name: "Refresh members", exact: true });
  await expect(refresh).toBeEnabled();
  await email.fill(recipient.email);
  const failed = gate();
  const saved = gate();
  let writes = 0;
  await page.route(`**${api}`, async route => {
    if (++writes === 1) {
      await failed.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Retry this invitation." }) });
    } else { await saved.promise; await route.continue(); }
  });
  await form.getByRole("button", { name: "Send invitation", exact: true }).click();
  await refresh.click();
  failed.release();
  await expect(form.getByRole("alert")).toHaveText("Retry this invitation.");
  await expect(refresh).toBeFocused();
  await expect(email).toHaveValue(recipient.email);
  await form.getByRole("button", { name: "Send invitation", exact: true }).click();
  await refresh.click();
  saved.release();
  await expect(form.getByRole("status")).toHaveText("Invitation sent.");
  await expect(refresh).toBeFocused();
  await expect(email).toHaveValue("");
});

test("accepting an invitation recovers errors and focuses the successful membership result", async ({ page, baseURL, isMobile }) => {
  const { workspace, recipient, token } = await seed(page, baseURL!, true);
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  }
  await page.goto(`/invite#token=${token}`);
  const failure = gate();
  let writes = 0;
  await page.route("**/api/invitations/accept", async route => {
    if (++writes === 1) {
      await failure.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Joining is temporarily unavailable. Try again." }) });
    } else await route.continue();
  });
  await page.getByRole("button", { name: "Accept invitation", exact: true }).click();
  const busy = page.getByRole("button", { name: "Joining…", exact: true });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  await busy.press("Enter");
  await expect.poll(() => writes).toBe(1);
  failure.release();
  const error = page.getByRole("alert");
  await expect(error).toHaveText("Joining is temporarily unavailable. Try again.");
  await expect(error).toBeFocused();
  await expect(page).toHaveURL(/\/invite#token=/);
  expect(await page.locator(".invitation-accept").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("invitation-accept-error.png"), fullPage: true });
  await page.keyboard.press("Tab");
  const accept = page.getByRole("button", { name: "Accept invitation", exact: true });
  await expect(accept).toBeFocused();
  await accept.press("Enter");
  const heading = page.getByRole("heading", { name: "Workspace joined", exact: true });
  await expect(heading).toBeFocused();
  await expect(heading).toHaveAccessibleDescription(`You joined ${workspace.name}.`);
  await expect(page).toHaveURL(/\/invite$/);
  expect(writes).toBe(2);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Open workspace", exact: true })).toBeFocused();
  await page.getByRole("link", { name: "Open workspace", exact: true }).click();
  await expect(page.getByRole("heading", { name: workspace.name, exact: true })).toBeVisible();
  const prisma = new PrismaClient();
  try {
    const member = await prisma.workspaceMember.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: workspace.id, userId: recipient.id } } });
    expect(member.role).toBe("MEMBER");
    expect(await prisma.workspaceMember.count({ where: { workspaceId: workspace.id } })).toBe(2);
    const invitation = await prisma.invitation.findFirstOrThrow({ where: { workspaceId: workspace.id, email: recipient.email } });
    expect(invitation.acceptedAt).not.toBeNull();
  } finally { await prisma.$disconnect(); }
});
