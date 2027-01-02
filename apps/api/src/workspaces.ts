import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { prisma, requireUser } from "./auth.js";
import { protectJsonWrites } from "./protect-json-writes.js";

export const workspaceRouter = Router();
const workspaceName = z.object({ name: z.string().trim().min(1).max(80) }).strict();
const select = { id: true, name: true } as const;

workspaceRouter.use(protectJsonWrites, requireUser);

workspaceRouter.get("/", async (_req, res, next) => {
  try {
    const memberships = await prisma.workspaceMember.findMany({
      where: { userId: res.locals.user.id },
      orderBy: [{ workspace: { createdAt: "asc" } }, { workspaceId: "asc" }],
      select: { workspace: { select }, role: true },
    });
    res.json({ workspaces: memberships.map(({ workspace, role }) => ({ ...workspace, role })) });
  } catch (error) { next(error); }
});

workspaceRouter.post("/", async (req, res, next) => {
  const parsed = workspaceName.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a workspace name between 1 and 80 characters." });
    return;
  }
  let creationKey: string | undefined;
  if (req.get("Idempotency-Key") !== undefined) {
    const key = z.string().uuid().safeParse(req.get("Idempotency-Key"));
    if (!key.success) { res.status(400).json({ error: "Use a valid workspace creation key." }); return; }
    creationKey = key.data.toLowerCase();
  }
  try {
    const userId: string = res.locals.user.id;
    const insert = (client: Prisma.TransactionClient) => client.workspace.create({
      data: { name: parsed.data.name, members: { create: { userId, role: "OWNER" } } },
      select,
    });
    const result = !creationKey ? { workspace: await insert(prisma), status: 201 }
      : await prisma.$transaction(async tx => {
        // An actor has no workspace yet: lock their user row to serialize keyed intents.
        await tx.$queryRaw(Prisma.sql`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`);
        const previous = await tx.workspaceCreation.findUnique({
          where: { userId_key: { userId, key: creationKey } },
        });
        const fingerprint = createHash("sha256").update(parsed.data.name).digest("hex");
        if (previous) {
          if (!previous.workspaceId) return { status: 410, error: "This workspace was already created and later removed. Cancel this form to start a separate workspace." };
          const workspace = await tx.workspace.findFirst({
            where: { id: previous.workspaceId, members: { some: { userId, role: "OWNER" } } }, select,
          });
          // Recheck current permission before disclosing any prior result.
          if (!workspace) return { status: 404, error: "Workspace unavailable." };
          if (previous.fingerprint !== fingerprint) return {
            status: 409, error: "This workspace was already created with a different name. Your revised draft has not been saved.", savedWorkspaceId: workspace.id,
          };
          return { status: 200, workspace };
        }
        const workspace = await insert(tx);
        await tx.workspaceCreation.create({ data: { userId, key: creationKey, fingerprint, workspaceId: workspace.id } });
        return { status: 201, workspace };
      });
    if ("workspace" in result) res.status(result.status).json({ workspace: { ...result.workspace, role: "OWNER" } });
    else res.status(result.status).json({ error: result.error, ...("savedWorkspaceId" in result && { savedWorkspaceId: result.savedWorkspaceId }) });
  } catch (error) { next(error); }
});

workspaceRouter.patch("/:id", async (req, res, next) => {
  const parsed = workspaceName.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a workspace name between 1 and 80 characters." });
    return;
  }
  try {
    const workspace = await prisma.workspace.update({
      where: {
        id: req.params.id,
        members: { some: { userId: res.locals.user.id, role: "OWNER" } },
      },
      data: { name: parsed.data.name },
      select,
    });
    res.json({ workspace: { ...workspace, role: "OWNER" } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      res.status(404).json({ error: "Workspace unavailable for renaming." });
      return;
    }
    next(error);
  }
});


workspaceRouter.get("/:id/members", async (req, res, next) => {
  try {
    const workspace = await prisma.workspace.findFirst({
      where: { id: req.params.id, members: { some: { userId: res.locals.user.id } } },
      select: { members: { orderBy: [{ role: "asc" }, { user: { name: "asc" } }], select: {
        role: true, user: { select: { id: true, name: true, email: true } },
      } } },
    });
    if (!workspace) { res.status(404).json({ error: "Workspace unavailable." }); return; }
    res.json({ members: workspace.members.map(({ role, user }) => ({ ...user, role })) });
  } catch (error) { next(error); }
});
