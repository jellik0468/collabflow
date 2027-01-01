import { publishProjectChange } from "./realtime.js";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { Router, type ErrorRequestHandler } from "express";
import { z } from "zod";
import { prisma, requireUser } from "./auth.js";
import { protectJsonWrites } from "./protect-json-writes.js";

export const projectRouter = Router({ mergeParams: true });
const details = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000),
}).strict();
const selection = { id: true, name: true, description: true, archivedAt: true } as const;
const unavailable = { error: "Workspace or project unavailable." };

class ProjectCreationConflict extends Error {
  constructor(readonly savedProjectId?: string) {
    super(savedProjectId
      ? "This project was already created with different details. Your revised draft has not been saved."
      : "This project was already created and later removed. Close this form and start a new project to create it again.");
  }
}

async function createProject(workspaceId: string, userId: string, payload: z.infer<typeof details>, key?: string) {
  const insert = async (client: Prisma.TransactionClient) => {
    const id = randomUUID();
    const workspace = await client.workspace.update({
      where: { id: workspaceId, members: { some: { userId, role: "OWNER" } } },
      data: { projects: { create: { id, ...payload } } },
      select: { projects: { where: { id }, select: selection } },
    });
    return workspace.projects[0];
  };
  if (!key) return { project: await insert(prisma), replayed: false };
  const fingerprint = createHash("sha256").update(JSON.stringify([payload.name, payload.description])).digest("hex");
  return prisma.$transaction(async tx => {
    // Serialize keyed creation attempts before checking or writing receipts in this workspace.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR UPDATE`);
    await tx.workspace.findFirstOrThrow({
      where: { id: workspaceId, members: { some: { userId, role: "OWNER" } } }, select: { id: true },
    });
    const previous = await tx.projectCreation.findUnique({
      where: { userId_workspaceId_key: { userId, workspaceId, key } },
      include: { project: { select: selection } },
    });
    if (previous) {
      if (!previous.project) throw new ProjectCreationConflict();
      if (previous.fingerprint !== fingerprint) throw new ProjectCreationConflict(previous.project.id);
      return { project: previous.project, replayed: true };
    }
    const project = await insert(tx);
    await tx.projectCreation.create({ data: { userId, workspaceId, key, fingerprint, projectId: project.id } });
    return { project, replayed: false };
  });
}

projectRouter.use(protectJsonWrites, requireUser);
projectRouter.use((req, res, next) => {
  const params = { ...req.params } as { workspaceId: string; projectId?: string };
  const changedProjectId = req.path.split("/")[1];
  if (["POST", "PATCH", "DELETE"].includes(req.method)) {
    res.on("finish", () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const projectId = changedProjectId;
        if (projectId) publishProjectChange(params.workspaceId, projectId);
      }
    });
  }
  next();
});

projectRouter.get("/", async (req, res, next) => {
  try {
    const { workspaceId } = req.params as { workspaceId: string };
    const workspace = await prisma.workspace.findFirst({
      where: { id: workspaceId, members: { some: { userId: res.locals.user.id } } },
      select: { projects: { select: selection, orderBy: [{ createdAt: "desc" }, { id: "asc" }] } },
    });
    if (!workspace) {
      res.status(404).json(unavailable);
      return;
    }
    res.json(workspace);
  } catch (error) { next(error); }
});

projectRouter.post("/", async (req, res, next) => {
  const parsed = details.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a project name up to 100 characters and a description up to 1,000 characters." });
    return;
  }
  let creationKey: string | undefined;
  if (req.get("Idempotency-Key") !== undefined) {
    const key = z.string().uuid().safeParse(req.get("Idempotency-Key"));
    if (!key.success) { res.status(400).json({ error: "Use a valid project creation key." }); return; }
    creationKey = key.data.toLowerCase();
  }
  try {
    const { workspaceId } = req.params as { workspaceId: string };
    const result = await createProject(workspaceId, res.locals.user.id, parsed.data, creationKey);
    res.status(result.replayed ? 200 : 201).json({ project: result.project });
  } catch (error) { next(error); }
});

projectRouter.patch("/:projectId", async (req, res, next) => {
  const parsed = details.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a project name up to 100 characters and a description up to 1,000 characters." });
    return;
  }
  try {
    const { workspaceId, projectId } = req.params as { workspaceId: string; projectId: string };
    const project = await prisma.project.update({
      where: {
        id: projectId,
        workspaceId,
        archivedAt: null,
        workspace: { members: { some: { userId: res.locals.user.id, role: "OWNER" } } },
      },
      data: parsed.data,
      select: selection,
    });
    res.json({ project });
  } catch (error) { next(error); }
});

projectRouter.post("/:projectId/archive", async (req, res, next) => {
  try {
    const { workspaceId, projectId } = req.params as { workspaceId: string; projectId: string };
    const where = {
      id: projectId,
      workspaceId,
      workspace: { members: { some: { userId: res.locals.user.id, role: "OWNER" as const } } },
    };
    const project = await prisma.$transaction(async transaction => {
      await transaction.project.updateMany({ where: { ...where, archivedAt: null }, data: { archivedAt: new Date() } });
      return transaction.project.findFirstOrThrow({ where, select: selection });
    });
    res.json({ project });
  } catch (error) { next(error); }
});

const projectNotFound: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof ProjectCreationConflict) {
    res.status(error.savedProjectId ? 409 : 410).json({ error: error.message, ...(error.savedProjectId && { savedProjectId: error.savedProjectId }) });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
    res.status(404).json(unavailable);
    return;
  }
  next(error);
};
projectRouter.use(projectNotFound);
