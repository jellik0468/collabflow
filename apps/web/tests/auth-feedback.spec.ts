import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release: () => release() };
}

test("login keeps pending focus, recovers errors and preserves the protected destination", async ({ page, baseURL, isMobile }) => {
  const prisma = new PrismaClient();
  const password = "browser-test-password";
  let email = "";
  let path = "";
  let userId = "";
  try {
    const user = await prisma.user.create({ data: { name: "Auth Reviewer", email: `${randomUUID()}@example.test`, passwordHash: await bcrypt.hash(password, 12) } });
    email = user.email; userId = user.id;
    const workspace = await prisma.workspace.create({ data: { name: "Auth studio", members: { create: { userId: user.id, role: "OWNER" } } } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Access review" } });
    const task = await prisma.task.create({ data: { projectId: project.id, title: "Review protected access" } });
    path = `/app/workspaces/${workspace.id}/projects/${project.id}?task=${task.id}`;
  } finally { await prisma.$disconnect(); }
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(path);
  const form = page.locator(".auth-form");
  const emailInput = form.getByRole("textbox", { name: "Email address", exact: true });
  const passwordInput = form.getByLabel("Password", { exact: true });
  let attempts = 0;
  const failed = gate();
  await page.route("**/api/auth/login", async route => {
    if (++attempts === 1) {
      await failed.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Sign in is temporarily unavailable. Try again." }) });
    } else await route.continue();
  });
  await emailInput.fill(email);
  await passwordInput.fill(password);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
  const busy = form.getByRole("button", { name: "Please wait…", exact: true });
  await expect(busy).toBeFocused();
  await expect(busy).toBeDisabled();
  await expect(form).toHaveAttribute("aria-busy", "true");
  await expect(emailInput).toBeDisabled();
  await expect(passwordInput).toBeDisabled();
  await busy.press("Enter");
  await expect.poll(() => attempts).toBe(1);
  failed.release();
  const error = form.getByRole("alert");
  await expect(error).toHaveText("Sign in is temporarily unavailable. Try again.");
  await expect(error).toBeFocused();
  await expect(form).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
  await expect(emailInput).toHaveValue(email);
  await expect(passwordInput).toHaveValue(password);
  expect(await page.locator(".auth-card").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("login-error.png"), fullPage: true });
  await page.keyboard.press("Tab");
  await expect(emailInput).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(passwordInput).toBeFocused();
  await page.keyboard.press("Tab");
  await form.getByRole("button", { name: "Sign in", exact: true }).press("Enter");
  await expect(page.getByRole("dialog", { name: "Review protected access", exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(path);
  expect(attempts).toBe(2);
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Review protected access", exact: true })).toBeVisible();
  const cookies = await page.context().cookies(baseURL!);
  expect(cookies.find(cookie => cookie.name === "collabflow_session")?.httpOnly).toBe(true);
  const check = new PrismaClient();
  try { expect(await check.session.count({ where: { userId } })).toBe(1); }
  finally { await check.$disconnect(); }
});

test("registration identifies invalid fields and retries without losing entered details", async ({ page, isMobile }) => {
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.addInitScript(() => localStorage.setItem("collabflow-theme", "dark"));
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/register");
  const form = page.locator(".auth-form");
  const name = form.getByRole("textbox", { name: "Full name", exact: true });
  const email = form.getByRole("textbox", { name: "Email address", exact: true });
  const password = form.getByLabel("Password", { exact: true });
  const address = `${randomUUID()}@example.test`;
  const failed = gate();
  let attempts = 0;
  await page.route("**/api/auth/register", async route => {
    if (++attempts === 1) {
      await failed.promise;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Registration unavailable. Try again." }) });
    } else await route.continue();
  });
  await form.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(name).toBeFocused();
  await name.fill("   ");
  await email.fill(address);
  await password.fill("browser-test-password");
  await form.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toHaveAccessibleDescription("Enter your full name.");
  await name.fill("Account Reviewer");
  await expect(form.getByRole("alert")).toHaveCount(0);
  await password.fill("x".repeat(73));
  await form.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(password).toBeFocused();
  await expect(password).toHaveAttribute("aria-invalid", "true");
  await expect(password).toHaveAccessibleDescription(/Use a shorter password/);
  expect(attempts).toBe(0);
  await page.screenshot({ path: test.info().outputPath("register-validation.png"), fullPage: true });
  await password.fill("browser-test-password");
  await expect(password).not.toHaveAttribute("aria-invalid", "true");
  await form.getByRole("button", { name: "Create account", exact: true }).click();
  const busy = form.getByRole("button", { name: "Please wait…", exact: true });
  await expect(busy).toBeFocused();
  await expect(name).toBeDisabled();
  await busy.press("Enter");
  await expect.poll(() => attempts).toBe(1);
  failed.release();
  await expect(form.getByRole("alert")).toBeFocused();
  await expect(name).toHaveValue("Account Reviewer");
  await expect(email).toHaveValue(address);
  await expect(password).toHaveValue("browser-test-password");
  await form.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Create your first workspace", exact: true })).toBeVisible();
  expect(attempts).toBe(2);
  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: address }, include: { sessions: true } });
    expect(user.name).toBe("Account Reviewer");
    expect(user.sessions).toHaveLength(1);
  } finally { await prisma.$disconnect(); }
});

test("switching authentication mode aborts the pending page request and keeps the return link", async ({ page }) => {
  const held = gate();
  await page.route("**/api/auth/login", async route => {
    await held.promise;
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Late response." }) });
  });
  await page.goto("/login?next=%2Fapp%2Fmy-tasks");
  await page.getByRole("textbox", { name: "Email address", exact: true }).fill("mode-switch@example.test");
  await page.getByLabel("Password", { exact: true }).fill("browser-test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Please wait…", exact: true })).toBeDisabled();
  const aborted = page.waitForEvent("requestfailed", request => request.url().endsWith("/api/auth/login"));
  await page.getByRole("link", { name: "Create an account", exact: true }).click();
  await aborted;
  held.release();
  await expect(page.getByRole("heading", { name: "Create your account", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/login?next=%2Fapp%2Fmy-tasks");
  await expect(page.locator(".auth-form").getByRole("alert")).toHaveCount(0);
});
