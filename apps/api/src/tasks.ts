import { publishProjectChange } from "./realtime.js";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, TaskPriority, TaskStatus } from "@prisma/client";
import { Router, type ErrorRequestHandler, type RequestHandler } from "express";
import { z } from "zod";
import { prisma, requireUser } from "./auth.js";
import { protectJsonWrites } from "./protect-json-writes.js";

export const taskRouter = Router({ mergeParams: true });
const details = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000),
  status: z.nativeEnum(TaskStatus),
  priority: z.nativeEnum(TaskPriority),
  dueDate: z.string().date().refine(value => value >= "0001-01-01").nullable(),
  assigneeId: z.string().min(1).max(128).nullable(),
  expectedVersion: z.number().int().positive().optional(),
}).strict();
const selection = {
  id: true, version: true, title: true, description: true, status: true, priority: true, dueDate: true, assigneeId: true,
} as const;
class TaskConflict extends Error {}
const conflictMessage = "This task changed while you were editing. Cancel editing to load the latest version, then retry.";
const unavailable = { error: "Project or task unavailable." };

function projectAccess(params: Record<string, string>, userId: string, assigneeId?: string | null): Prisma.ProjectWhereInput {
  const memberships = [{ members: { some: { userId } } }];
  if (assigneeId) memberships.push({ members: { some: { userId: assigneeId } } });
  return { id: params.projectId, workspaceId: params.workspaceId, workspace: { AND: memberships } };
}

class TaskCreationConflict extends Error {
  constructor(readonly savedTaskId?: string) {
    super(savedTaskId
      ? "This task was already created with different details. Your revised draft has not been saved."
      : "This task was already created and later removed. Close this panel and start a new task to create it again.");
  }
}

type CreationPayload = Omit<z.infer<typeof details>, "expectedVersion">;

async function createTask(params: Record<string, string>, userId: string, payload: CreationPayload, key?: string) {
  const insert = async (client: Prisma.TransactionClient) => {
    const id = randomUUID();
    const { assigneeId, dueDate, ...fields } = payload;
    const { tasks } = await client.project.update({
      where: { ...projectAccess(params, userId, assigneeId), id: params.projectId, archivedAt: null },
      data: { tasks: { create: {
        ...fields, id, assigneeId, dueDate: dueDate ? new Date(dueDate) : null,
        ...(assigneeId && { notifications: { create: { userId: assigneeId, kind: "TASK_ASSIGNED" } } }),
      } } },
      select: { tasks: { where: { id }, select: selection } },
    });
    return tasks[0];
  };
  if (!key) return { task: await insert(prisma), replayed: false };
  const fingerprint = createHash("sha256").update(JSON.stringify([
    payload.title, payload.description, payload.status, payload.priority, payload.dueDate, payload.assigneeId,
  ])).digest("hex");
  return prisma.$transaction(async tx => {
    // Serialize creation attempts in this project before checking or writing their receipts.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Project" WHERE id = ${params.projectId} FOR UPDATE`);
    await tx.project.findFirstOrThrow({
      where: { ...projectAccess(params, userId), archivedAt: null }, select: { id: true },
    });
    const previous = await tx.taskCreation.findUnique({
      where: { userId_projectId_key: { userId, projectId: params.projectId, key } },
      include: { task: { select: selection } },
    });
    if (previous) {
      if (!previous.task) throw new TaskCreationConflict();
      if (previous.fingerprint !== fingerprint) throw new TaskCreationConflict(previous.task.id);
      return { task: previous.task, replayed: true };
    }
    const task = await insert(tx);
    await tx.taskCreation.create({ data: { userId, projectId: params.projectId, key, fingerprint, taskId: task.id } });
    return { task, replayed: false };
  });
}

taskRouter.use(protectJsonWrites, requireUser);
taskRouter.use((req, res, next) => {
  const params = { ...req.params } as { workspaceId: string; projectId?: string };
  if (["POST", "PATCH", "DELETE"].includes(req.method)) {
    res.on("finish", () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        publishProjectChange(params.workspaceId, params.projectId!);
      }
    });
  }
  next();
});
taskRouter.get("/", async (req, res, next) => {
  try {
    const project = await prisma.project.findFirstOrThrow({
      where: projectAccess(req.params, res.locals.user.id),
      select: {
        tasks: { select: selection, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
        workspace: { select: { members: { select: { user: { select: { id: true, name: true } } }, orderBy: [{ user: { name: "asc" } }, { userId: "asc" }] } } },
      },
    });
    res.json({ tasks: project.tasks, assignees: project.workspace.members.map(member => member.user) });
  } catch (error) { next(error); }
});

function saveTask(creating: boolean): RequestHandler {
  return async (req, res, next) => {
    const parsed = details.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Enter a valid title, description, status, priority, assignee and due date." });
      return;
    }
    let creationKey: string | undefined;
    if (creating && req.get("Idempotency-Key") !== undefined) {
      const key = z.string().uuid().safeParse(req.get("Idempotency-Key"));
      if (!key.success) { res.status(400).json({ error: "Use a valid task creation key." }); return; }
      creationKey = key.data.toLowerCase();
    }
    const { dueDate, assigneeId, expectedVersion, ...fields } = parsed.data;
    const data = { ...fields, assigneeId, dueDate: dueDate ? new Date(dueDate) : null };
    const project = { ...projectAccess(req.params, res.locals.user.id, assigneeId), archivedAt: null };
    try {
      if (creating) {
        const result = await createTask(req.params, res.locals.user.id, { ...fields, dueDate, assigneeId }, creationKey);
        res.status(result.replayed ? 200 : 201).json({ task: result.task });
        return;
      }
      const task = await prisma.$transaction(async tx => {
        // Lock the task before comparing assignments so concurrent saves emit one notification per change.
        await tx.$queryRaw(Prisma.sql`SELECT id FROM "Task" WHERE id = ${req.params.taskId} FOR UPDATE`);
        const previous = await tx.task.findFirstOrThrow({
          where: { id: req.params.taskId, project }, select: { assigneeId: true, version: true },
        });
        if (expectedVersion !== undefined && expectedVersion !== previous.version) throw new TaskConflict();
        return tx.task.update({
          where: { id: req.params.taskId, project },
          data: { ...data, version: { increment: 1 }, ...(assigneeId && assigneeId !== previous.assigneeId && {
            notifications: { create: { userId: assigneeId, kind: "TASK_ASSIGNED" } },
          }) },
          select: selection,
        });
      });
      res.json({ task });
    } catch (error) { next(error); }
  };
}

taskRouter.post("/", saveTask(true));
taskRouter.patch("/:taskId", saveTask(false));

taskRouter.patch("/:taskId/status", async (req, res, next) => {
  const parsed = z.object({ status: z.nativeEnum(TaskStatus) }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose a valid task status." });
    return;
  }
  try {
    const task = await prisma.task.update({
      where: {
        id: req.params.taskId,
        project: { ...projectAccess(req.params, res.locals.user.id), archivedAt: null },
      },
      data: { ...parsed.data, version: { increment: 1 } },
      select: selection,
    });
    res.json({ task });
  } catch (error) { next(error); }
});

taskRouter.delete<{ workspaceId: string; projectId: string; taskId: string }>("/:taskId", async (req, res, next) => {
  try {
    await prisma.task.delete({
      where: {
        id: req.params.taskId,
        project: {
          id: req.params.projectId,
          workspaceId: req.params.workspaceId,
          archivedAt: null,
          workspace: { members: { some: { userId: res.locals.user.id, role: "OWNER" } } },
        },
      },
    });
    res.sendStatus(204);
  } catch (error) { next(error); }
});

const taskNotFound: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof TaskCreationConflict) {
    res.status(error.savedTaskId ? 409 : 410).json({ error: error.message, ...(error.savedTaskId && { savedTaskId: error.savedTaskId }) });
    return;
  }
  if (error instanceof TaskConflict) {
    res.status(409).json({ error: conflictMessage });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
    res.status(404).json(unavailable);
    return;
  }
  next(error);
};
taskRouter.use(taskNotFound);
