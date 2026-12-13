import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function seed(page: Page, origin: string, role: "OWNER" | "MEMBER" = "OWNER") {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name: "Alexandra".repeat(10), email: `${"long.member.email".repeat(3)}.${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    const teammate = await prisma.user.create({ data: { name: "Taylor Chen", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    const workspace = await prisma.workspace.create({ data: { name: "Members studio", members: { create: [{ userId: user.id, role }, { userId: teammate.id, role: role === "OWNER" ? "MEMBER" : "OWNER" }] } } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    return { user, workspace, api: `**/api/workspaces/${workspace.id}/members` };
  } finally { await prisma.$disconnect(); }
}

test("member rows fit long details and refreshing preserves invitation drafts with focus", async ({ page, baseURL, isMobile }) => {
  const { user, workspace, api } = await seed(page, baseURL!);
  if (isMobile) { await page.setViewportSize({ width: 320, height: 800 }); await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark")); }
  await page.goto("/app/members");
  const roster = page.getByRole("region", { name: "Workspace members", exact: true });
  const rows = roster.locator(".member-list > li");
  await expect(rows).toHaveCount(2);
  await expect(roster.getByText(user.name, { exact: true })).toBeVisible();
  await expect(roster.getByText(user.email, { exact: true })).toBeVisible();
  await expect(roster.getByText("Owner", { exact: true })).toBeVisible();
  await expect(roster.getByText("Member", { exact: true })).toBeVisible();
  const email = page.getByRole("textbox", { name: "Email address", exact: true });
  await email.fill("draft@example.test");
  let fail = true;
  let gated = false;
  let release = () => {};
  let reads = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(api, async route => {
    reads++;
    if (fail) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else { if (gated) await gate; await route.continue(); }
  });
  await roster.getByRole("button", { name: "Refresh members", exact: true }).click();
  await expect(roster.getByRole("alert")).toHaveText("Could not load members.");
  await expect(rows).toHaveCount(2);
  await expect(email).toHaveValue("draft@example.test");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath("members-recovery.png"), fullPage: true });
  fail = false;
  gated = true;
  await roster.getByRole("button", { name: "Retry members", exact: true }).click();
  const refreshing = roster.getByRole("button", { name: "Refreshing members…", exact: true });
  await expect(refreshing).toBeDisabled();
  await refreshing.press("Enter");
  await expect.poll(() => reads).toBe(2);
  const prisma = new PrismaClient();
  try {
    await prisma.user.create({ data: { name: "New teammate", email: `${randomUUID()}@example.test`, passwordHash: "unused-session-fixture", memberships: { create: { workspaceId: workspace.id, role: "MEMBER" } } } });
  } finally { await prisma.$disconnect(); }
  release();
  await expect(rows).toHaveCount(3);
  await expect(roster.getByText("3 people in this workspace", { exact: true })).toBeVisible();
  await expect(roster.getByRole("alert")).toHaveCount(0);
  await expect(roster.getByRole("button", { name: "Refresh members", exact: true })).toBeFocused();
  await expect(email).toHaveValue("draft@example.test");
});

test("initial member failures retry with a loading announcement without resetting an invitation", async ({ page, baseURL }) => {
  const { api } = await seed(page, baseURL!);
  let fail = true;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(api, async route => {
    if (fail) await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    else { await gate; await route.continue(); }
  });
  await page.goto("/app/members");
  const roster = page.getByRole("region", { name: "Workspace members", exact: true });
  await expect(roster.getByRole("alert")).toHaveText("Could not load members.");
  const email = page.getByRole("textbox", { name: "Email address", exact: true });
  await email.fill("keep@example.test");
  fail = false;
  await roster.getByRole("button", { name: "Retry members", exact: true }).click();
  await expect(roster.getByRole("status")).toHaveText("Loading members…");
  await expect(roster.getByRole("button", { name: "Refreshing members…", exact: true })).toBeDisabled();
  release();
  await expect(roster.locator(".member-list > li")).toHaveCount(2);
  await expect(roster.getByRole("alert")).toHaveCount(0);
  await expect(email).toHaveValue("keep@example.test");
});

test("members get clear owner-only invitation guidance and access denial clears cached roster", async ({ page, baseURL }) => {
  const { api } = await seed(page, baseURL!, "MEMBER");
  await page.goto("/app/members");
  const roster = page.getByRole("region", { name: "Workspace members", exact: true });
  await expect(roster.locator(".member-list > li")).toHaveCount(2);
  await expect(page.getByRole("heading", { name: "Inviting teammates", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send invitation", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Email address", exact: true })).toHaveCount(0);
  await page.route(api, route => route.fulfill({ status: 403, contentType: "application/json", body: "{}" }));
  await roster.getByRole("button", { name: "Refresh members", exact: true }).click();
  await expect(roster.getByRole("alert")).toHaveText("Could not load members.");
  await expect(roster.locator(".member-list > li")).toHaveCount(0);
  await expect(roster.getByRole("button", { name: "Retry members", exact: true })).toBeFocused();
});
