import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("settings keeps long account details readable and theme feedback matches persisted controls", async ({ page, baseURL, isMobile }) => {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  const name = "Alexandra".repeat(10);
  const email = `${"long.account.name".repeat(3)}.${randomUUID()}@example.test`;
  try {
    const user = await prisma.user.create({ data: { name, email, passwordHash: "unused-browser-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: baseURL!, httpOnly: true, sameSite: "Lax" }]);
  } finally { await prisma.$disconnect(); }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/app/settings");
  const account = page.getByRole("region", { name: "Account", exact: true });
  await expect(account.getByText(name, { exact: true })).toBeVisible();
  await expect(account.getByText(email, { exact: true })).toBeVisible();
  const appearance = page.getByRole("region", { name: "Appearance", exact: true });
  const theme = appearance.getByRole("combobox", { name: "Theme", exact: true });
  await expect(theme).toHaveAccessibleDescription("Applies across CollabFlow and stays saved in this browser.");
  await expect(appearance.getByRole("status")).toBeEmpty();
  await theme.focus();
  await page.keyboard.press("d");
  await page.keyboard.press("Enter");
  await expect(theme).toHaveValue("dark");
  await expect(theme).toBeFocused();
  await expect(appearance.getByRole("status")).toHaveText("Dark theme applied. Saved for this browser.");
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath("settings-dark.png"), fullPage: true });
  await page.reload();
  await expect(theme).toHaveValue("dark");
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  if (isMobile) await page.keyboard.press("Escape");
  await expect(theme).toHaveValue("light");
  await theme.selectOption("dark");
  await theme.selectOption("light");
  await expect(appearance.getByRole("status")).toHaveText("Light theme applied. Saved for this browser.");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath("settings-light.png"), fullPage: true });
});
