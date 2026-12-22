import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";

/** Layout fixtures authenticate directly so auth rate limits remain for auth tests. */
export async function seedSession(page: Page, origin: string, name: string, email = `${randomUUID()}@example.test`) {
  const prisma = new PrismaClient();
  const token = randomBytes(32).toString("base64url");
  try {
    const user = await prisma.user.create({ data: { name, email, passwordHash: "unused-session-fixture" } });
    await prisma.session.create({ data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86400000) } });
    await page.context().addCookies([{ name: "collabflow_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    return user;
  } finally { await prisma.$disconnect(); }
}
