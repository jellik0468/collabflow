import { formatDueDate } from "./date-format";
import { apiFetch } from "./api";
import { ActionConfirmation } from "./action-confirmation";
import { focusFeedback } from "./focus-feedback";
import { useFormReturnFocus } from "./use-form-feedback";
import { TaskComments } from "./comments";
import { ProjectOverview } from "./project-overview";
import { useProjectSync } from "./use-project-sync";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { CalendarDays, Plus, RefreshCw, UserRound, X } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";

const statuses = { TODO: "To do", IN_PROGRESS: "In progress", DONE: "Done" };
type TaskStatus = keyof typeof statuses;
const lanes = Object.entries(statuses) as [TaskStatus, string][];
const priorities = { LOW: "Low", MEDIUM: "Medium", HIGH: "High" };
type TaskFields = {
  title: string; description: string; status: TaskStatus; priority: keyof typeof priorities;
  dueDate: string | null; assigneeId: string | null; expectedVersion?: number;
};
type Task = TaskFields & { id: string; version: number };
type Person = { id: string; name: string };
type TaskData = { tasks: Task[]; assignees: Person[] };

class TaskRequestError extends Error {
  constructor(message: string, readonly status: number, readonly savedTaskId?: string) { super(message); }
}

async function request<T>(url: string, signal?: AbortSignal, method = "GET", body?: object, headers?: Record<string, string>): Promise<T> {
  const response = await apiFetch(url, {
    cache: "no-store", signal, method,
    ...(body && { headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }),
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new TaskRequestError(data?.error ?? "Could not load or save tasks. Try again.", response.status, typeof data?.savedTaskId === "string" ? data.savedTaskId : undefined);
  return data;
}

export function ProjectTasks({ workspaceId, projectId, archived, canDelete }: {
  workspaceId: string; projectId: string; archived: boolean; canDelete: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const taskHeading = useRef<HTMLHeadingElement>(null);
  const selected = params.get("task");
  const creating = params.get("newTask") === "1" && !archived && !selected;
  const [data, setData] = useState<TaskData | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState("");
  const [moveFailures, setMoveFailures] = useState<Record<string, { status: TaskStatus; message: string }>>({});
  const pendingMoves = useRef(new Set<string>());
  const [moving, setMoving] = useState<ReadonlySet<string>>(new Set());
  const moveFocus = useRef(new Map<string, { control: HTMLElement; failed: boolean }>());
  const [dragging, setDragging] = useState<string | null>(null);
  const draggingTask = useRef<string | null>(null);
  const [dropLane, setDropLane] = useState<TaskStatus | null>(null);
  const view = params.get("view") === "overview" ? "overview" : params.get("view") === "list" ? "list" : "board";
  const listView = view === "list";
  const refresh = useCallback(() => setAttempt(value => value + 1), []);
  const connected = useProjectSync(workspaceId, projectId, refresh);
  const endpoint = `/api/workspaces/${workspaceId}/projects/${projectId}/tasks`;
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    request<TaskData>(endpoint, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setData(result); setFailed(false); } })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof TaskRequestError && [401, 403, 404].includes(error.status)) setData(null);
        setFailed(true);
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint, attempt]);

  useEffect(() => {
    for (const [id, outcome] of moveFocus.current) {
      if (moving.has(id) || pendingMoves.current.has(id)) continue;
      moveFocus.current.delete(id);
      if (document.activeElement === document.body || document.activeElement === outcome.control) {
        focusFeedback(document.getElementById(outcome.failed ? `task-move-error-${id}` : `task-status-${id}`));
      }
    }
  }, [moving, moveFailures, data]);

  function taskParams(id?: string, newTask = false) {
    const next = new URLSearchParams(params);
    next.delete("task");
    next.delete("newTask");
    if (id) next.set("task", id);
    if (newTask) next.set("newTask", "1");
    return next;
  }
  function close() { setParams(taskParams(), { replace: true }); }

  if (!data) return <section className="panel project-load-state" aria-label="Project tasks" aria-busy={loading}>
    <span className="project-load-icon" aria-hidden="true"><RefreshCw size={24} /></span>
    {failed && !loading ? <>
      <h2 ref={taskHeading} tabIndex={-1}>Tasks unavailable</h2><p role="alert">Could not load project tasks.</p>
      <p>Check your connection and project access, then try again.</p>
      <button className="primary-button" onClick={refresh}>Try again</button>
    </> : <><h2>Tasks</h2><p role="status">Loading tasks…</p></>}
  </section>;
  const { tasks, assignees } = data;
  const active = tasks.find(task => task.id === selected);
  const person = (task: Task) => assignees.find(item => item.id === task.assigneeId)?.name ?? "Unassigned";

  async function save(fields: TaskFields, creationKey?: string, signal?: AbortSignal) {
    const { task } = await request<{ task: Task }>(active ? `${endpoint}/${active.id}` : endpoint,
      signal, active ? "PATCH" : "POST", fields, !active && creationKey ? { "Idempotency-Key": creationKey } : undefined).catch(error => {
        if (error instanceof TaskRequestError && error.status === 409) refresh();
        throw error;
      });
    setData(current => {
      if (!current) return current;
      const exists = current.tasks.some(item => item.id === task.id);
      return { ...current, tasks: exists
        ? current.tasks.map(item => item.id === task.id && item.version <= task.version ? task : item)
        : active ? current.tasks : [...current.tasks, task] };
    });
    setNotice(active ? "Task updated." : "Task created.");
    return task.id;
  }
  async function remove(id: string) {
    const taskUrl = window.location.href;
    await request<void>(`${endpoint}/${id}`, undefined, "DELETE", {});
    setData(current => current && ({ ...current, tasks: current.tasks.filter(item => item.id !== id) }));
    setNotice("Task deleted.");
    if (window.location.href === taskUrl) close();
  }

  function clearMoveFailure(id: string) {
    setMoveFailures(previous => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  function queueMoveFocus(id: string, control: HTMLElement, failed: boolean) {
    moveFocus.current.set(id, { control, failed });
  }

  async function moveTask(id: string, status: TaskStatus, control?: HTMLElement) {
    const current = tasks.find(task => task.id === id);
    if (!current || archived || pendingMoves.current.has(id)) return;
    const restoreFocus = control && document.activeElement === control;
    // A live refresh may already have confirmed a write whose response was lost.
    if (current.status === status) {
      if (moveFailures[id]) {
        clearMoveFailure(id);
        setNotice(`${current.title} is already ${statuses[status]}.`);
        if (restoreFocus) queueMoveFocus(id, control, false);
      }
      return;
    }
    pendingMoves.current.add(id);
    setMoving(previous => new Set(previous).add(id));
    setNotice("");
    let failed = false;
    try {
      const { task } = await request<{ task: Task }>(`${endpoint}/${id}/status`, undefined, "PATCH", { status });
      setData(previous => previous && ({
        ...previous,
        tasks: previous.tasks.map(item => item.id === id && item.version <= task.version
          ? { ...item, status: task.status, version: task.version } : item),
      }));
      clearMoveFailure(id);
      setNotice(`${task.title}: status change saved.`);
    } catch (error) {
      failed = true;
      setMoveFailures(previous => ({ ...previous, [id]: {
        status, message: error instanceof Error ? error.message : "Check your connection and try again.",
      } }));
    } finally {
      pendingMoves.current.delete(id);
      setMoving(previous => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
      if (restoreFocus) queueMoveFocus(id, control, failed);
    }
  }

  function changeView(nextView: "board" | "list" | "overview") {
    const next = new URLSearchParams(params);
    if (nextView !== "board") next.set("view", nextView);
    else next.delete("view");
    setParams(next);
  }

  function endDrag() {
    draggingTask.current = null;
    setDragging(null);
    setDropLane(null);
  }

  function taskCard(task: Task, draggable: boolean) {
    const failure = moveFailures[task.id];
    const pending = moving.has(task.id);
    const errorId = `task-move-error-${task.id}`;
    const pendingId = `task-move-pending-${task.id}`;
    const description = [failure ? errorId : "", pending ? pendingId : ""].filter(Boolean).join(" ") || undefined;
    return <li key={task.id} className="board-card" data-dragging={dragging === task.id}
      data-editable={!archived} data-status-pending={pending}>
      <Link to={`?${taskParams(task.id)}`} draggable={draggable && !archived && !moving.has(task.id)}
        onDragStart={event => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", task.id);
          // Native drag events can arrive before React commits the visual state.
          draggingTask.current = task.id;
          setDragging(task.id);
        }} onDragEnd={endDrag}>
        <strong className="task-card-title">{task.title}</strong>
        <span className="task-card-meta">
          {listView && <span className="task-status-label">{statuses[task.status]}</span>}
          <span className={`priority ${task.priority.toLowerCase()}`}>{priorities[task.priority]} priority</span>
          <span className="task-assignee"><UserRound size={14} aria-hidden="true" /><span>{person(task)}</span></span>
        </span>
        {task.dueDate && <span className="task-card-due"><CalendarDays size={14} aria-hidden="true" />
          <time dateTime={task.dueDate.slice(0, 10)}>Due {formatDueDate(task.dueDate)}</time>
        </span>}
      </Link>
      {!archived && <div className="board-card-status">
        <label htmlFor={`task-status-${task.id}`}>Status</label>
        <select id={`task-status-${task.id}`} aria-label={`Status for ${task.title}`} aria-describedby={description}
          value={task.status} disabled={pending}
          onChange={event => void moveTask(task.id, event.target.value as TaskStatus, event.currentTarget)}>
          {lanes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {pending && <p id={pendingId} className="task-status-saving" role="status">Saving status…</p>}
        {failure && <>
          <p id={errorId} className="task-status-error" role="alert" tabIndex={-1}>
            Could not change status to {statuses[failure.status]}. {failure.message}
          </p>
          <button type="button" className="project-secondary" aria-disabled={pending} aria-describedby={errorId}
            onClick={event => void moveTask(task.id, failure.status, event.currentTarget)}>
            <RefreshCw size={14} aria-hidden="true" />{pending ? "Saving…" : "Try again"}
          </button>
        </>}
      </div>}
    </li>;
  }

  return <section className="panel task-section" aria-label="Project tasks">
    <div className="project-page-heading"><h2 ref={taskHeading} tabIndex={-1}>Tasks</h2>
      {!archived && <button className="primary-button" onClick={() => setParams(taskParams(undefined, true))}><Plus size={16} /> New task</button>}
    </div>
    <div className="board-view-switch" role="group" aria-label="Task view">
      <button type="button" aria-pressed={view === "board"} onClick={() => changeView("board")}>Board</button>
      <button type="button" aria-pressed={listView} onClick={() => changeView("list")}>List</button>
      <button type="button" aria-pressed={view === "overview"} onClick={() => changeView("overview")}>Overview</button>
    </div>
    <TaskRefreshFeedback failed={failed} loading={loading} onRefresh={refresh} />
    <p className="sync-status" role="status">{connected ? "Live updates connected" : "Live updates disconnected. Reconnecting…"}</p>
    {notice && <p role="status">{notice}</p>}
    {!tasks.length && view !== "overview" && <p>No tasks in this project yet.</p>}
    {view === "overview" ? <ProjectOverview tasks={tasks} assignees={assignees} archived={archived} loading={loading} stale={failed}
      taskHref={id => `?${taskParams(id)}`} onCreate={() => setParams(taskParams(undefined, true))} onViewTasks={() => changeView("list")} /> : listView ? <ul className="task-list task-list-view board-card-list">{tasks.map(task => taskCard(task, false))}</ul>
      : <div className="project-board" aria-label="Kanban board">
        {lanes.map(([status, label]) => {
          const laneTasks = tasks.filter(task => task.status === status);
          return <section key={status} className="board-lane" aria-label={`${label} column`}
            data-drop-active={dropLane === status}
            onDragOver={event => {
              if (!draggingTask.current || archived) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setDropLane(status);
            }}
            onDragLeave={event => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                setDropLane(current => current === status ? null : current);
              }
            }}
            onDrop={event => {
              if (!draggingTask.current || archived) return;
              event.preventDefault();
              const id = event.dataTransfer.getData("text/plain");
              if (id === draggingTask.current) void moveTask(id, status);
              endDrag();
            }}>
            <div className="board-lane-heading"><h3>{label}</h3><span aria-label={`${laneTasks.length} tasks`}>{laneTasks.length}</span></div>
            {laneTasks.length ? <ul className="task-list board-card-list">{laneTasks.map(task => taskCard(task, true))}</ul> : <p className="board-empty">No tasks</p>}
          </section>;
        })}
      </div>}
    {(creating || selected) && <TaskPanel key={active?.id ?? selected ?? "new"}
      title={active?.title ?? (creating ? "New task" : "Task unavailable")} onClose={close} fallbackFocusRef={taskHeading}>
      <TaskRefreshFeedback failed={failed} loading={loading} onRefresh={refresh} />
      {active || creating
        ? <TaskDetails task={active} assignees={assignees} assignee={active ? person(active) : ""} archived={archived}
            canDelete={canDelete} onOpenSavedTask={id => setParams(taskParams(id), { replace: true })} onSave={async (fields, creationKey, signal) => {
              const taskUrl = window.location.href;
              const id = await save(fields, creationKey, signal);
              if (creating && window.location.href === taskUrl) setParams(taskParams(id), { replace: true });
            }} onDelete={remove} />
        : <p>This task could not be found in the project.</p>}
      {active && <TaskComments key={active.id} workspaceId={workspaceId} projectId={projectId} taskId={active.id} archived={archived} />}
    </TaskPanel>}
  </section>;
}

function TaskRefreshFeedback({ failed, loading, onRefresh }: { failed: boolean; loading: boolean; onRefresh: () => void }) {
  return <div className={`project-refresh task-refresh ${failed ? "project-refresh-failed" : ""}`}>
    <div>{failed ? <><p role="alert">Could not refresh tasks.</p><p>Showing tasks from the last successful update. Your open drafts are still here.</p></>
      : <p role="status">{loading ? "Refreshing tasks…" : "Tasks are up to date."}</p>}</div>
    <button type="button" className="project-secondary" aria-disabled={loading} onClick={() => { if (!loading) onRefresh(); }}>
      <RefreshCw size={15} aria-hidden="true" />{loading ? "Refreshing…" : failed ? "Try again" : "Refresh tasks"}
    </button>
  </div>;
}

function TaskPanel({ title, onClose, children, fallbackFocusRef }: {
  title: string; onClose: () => void; children: ReactNode; fallbackFocusRef: RefObject<HTMLHeadingElement>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement : null;
    element?.showModal();
    return () => {
      element?.close();
      const target = opener?.isConnected && !element?.contains(opener) ? opener : fallbackFocusRef.current;
      if (target?.isConnected) target.focus({ preventScroll: target === opener });
    };
  }, [fallbackFocusRef]);
  return <dialog ref={dialog} className="task-dialog" aria-labelledby="real-task-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="task-dialog-header">
      <h2 id="real-task-title">{title}</h2>
      <button className="icon-button" aria-label="Close task panel" onClick={onClose}><X size={20} /></button>
    </div>
    <div className="task-dialog-body">{children}</div>
  </dialog>;
}


function TaskDetails({ task, assignees, assignee, archived, canDelete, onSave, onDelete, onOpenSavedTask }: {
  task?: Task; assignees: Person[]; assignee: string; archived: boolean; canDelete: boolean;
  onSave: (fields: TaskFields, creationKey?: string, signal?: AbortSignal) => Promise<void>; onDelete: (id: string) => Promise<void>;
  onOpenSavedTask: (id: string) => void;
}) {
  const [editing, setEditing] = useState(!task);
  const [editSnapshot, setEditSnapshot] = useState(task);
  const [confirming, setConfirming] = useState(false);
  const deleteTrigger = useFormReturnFocus(confirming);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [creationUncertain, setCreationUncertain] = useState(false);
  const [savedCreationId, setSavedCreationId] = useState<string>();
  const creationKey = useRef<string>();
  const saveRequest = useRef<AbortController>();
  useEffect(() => () => saveRequest.current?.abort(), []);
  const [titleInvalid, setTitleInvalid] = useState(false);
  const taskForm = useRef<HTMLFormElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const errorSummary = useRef<HTMLParagraphElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const savedMessage = useRef<HTMLParagraphElement>(null);
  const saving = useRef(false);
  const wasEditing = useRef(editing);
  const errorId = useId();
  useEffect(() => {
    const active = document.activeElement;
    if (!pending && error && (titleInvalid || active === document.body || taskForm.current?.contains(active))) {
      focusFeedback(titleInvalid ? titleInput.current : errorSummary.current);
    }
  }, [pending, error, titleInvalid]);
  useEffect(() => {
    if (!wasEditing.current && editing) focusFeedback(titleInput.current);
    if (wasEditing.current && !editing && document.activeElement === document.body) {
      focusFeedback(editButton.current ?? savedMessage.current);
    }
    wasEditing.current = editing;
  }, [editing]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || saving.current || savedCreationId) return;
    const data = new FormData(event.currentTarget);
    const title = String(data.get("title")).trim();
    if (!title) { setTitleInvalid(true); setError("Enter a task title."); return; }
    saving.current = true;
    setTitleInvalid(false);
    setPending(true);
    setError("");
    try {
      if (!task) creationKey.current ??= crypto.randomUUID();
      saveRequest.current ??= new AbortController();
      await onSave({
        title, description: String(data.get("description")), expectedVersion: editSnapshot?.version,
        status: data.get("status") as TaskFields["status"], priority: data.get("priority") as TaskFields["priority"],
        assigneeId: String(data.get("assigneeId")) || null, dueDate: String(data.get("dueDate")) || null,
      }, task ? undefined : creationKey.current, saveRequest.current.signal);
      setEditing(false);
      setSaved(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the task.");
      if (!task) {
        setCreationUncertain(!(error instanceof TaskRequestError) || error.status >= 500);
        setSavedCreationId(error instanceof TaskRequestError ? error.savedTaskId : undefined);
      }
    }
    finally { saving.current = false; setPending(false); }
  }

  return <>
    {error && <p ref={errorSummary} id={errorId} tabIndex={-1} className="task-message" role="alert">{error}</p>}
    {!task && !pending && (creationUncertain || savedCreationId) && <section className="task-edit-update task-create-recovery" aria-label="Task creation recovery">
      <p role="status">{savedCreationId
        ? "Your revised draft is kept here. Open the saved task to review the confirmed result."
        : "Your draft is kept. Retry to confirm the same task."}</p>
      {savedCreationId && <>
        <button type="button" className="project-secondary" onClick={() => onOpenSavedTask(savedCreationId)}>Open saved task</button>
        <p className="task-edit-help">To create a separate task, close this panel and start a new task.</p>
      </>}
    </section>}
    {editing && !pending && task && editSnapshot && task.version > editSnapshot.version &&
      <TaskLatestReview task={task} assignee={assignee} />}
    {editing ? <form ref={taskForm} className="project-form task-form" onSubmit={save} aria-busy={pending} aria-describedby={error ? errorId : undefined}>
      <label>Task title<input ref={titleInput} name="title" required maxLength={120} defaultValue={editSnapshot?.title} disabled={pending}
        aria-invalid={titleInvalid || undefined} aria-describedby={titleInvalid ? errorId : undefined}
        onChange={() => { if (titleInvalid) { setTitleInvalid(false); setError(""); } }} /></label>
      <label>Description<textarea name="description" rows={4} maxLength={2000} defaultValue={editSnapshot?.description} disabled={pending} /></label>
      <label>Status<select name="status" defaultValue={editSnapshot?.status ?? "TODO"} disabled={pending}>
        {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Priority<select name="priority" defaultValue={editSnapshot?.priority ?? "MEDIUM"} disabled={pending}>
        {Object.entries(priorities).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Assignee<select name="assigneeId" defaultValue={assignees.some(item => item.id === editSnapshot?.assigneeId) ? editSnapshot?.assigneeId ?? "" : ""} disabled={pending}>
        <option value="">Unassigned</option>
        {assignees.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Due date<input name="dueDate" type="date" min="0001-01-01" max="9999-12-31" defaultValue={editSnapshot?.dueDate?.slice(0, 10)} disabled={pending} /></label>
      <div className="project-actions">
        {!savedCreationId && <button className="primary-button" aria-disabled={pending}>{pending ? "Saving…" : task ? "Save task" : creationUncertain ? "Retry creation" : "Create task"}</button>}
        {task && <button type="button" className="project-secondary" disabled={pending} onClick={() => { setEditing(false); setError(""); }}>Cancel</button>}
      </div>
    </form> : task && <>
      {saved && <p ref={savedMessage} tabIndex={-1} className="form-success" role="status">Task saved.</p>}
      {task.description && <p className="project-description">{task.description}</p>}
      <TaskMetadata task={task} assignee={assignee} />
      {!archived && (confirming ? <ActionConfirmation title="Delete this task?" description="This permanently removes the task and its comments. This action cannot be undone." confirmLabel="Confirm delete" pendingLabel="Deleting…" failureMessage="Could not delete the task." onConfirm={() => onDelete(task.id)} onCancel={() => setConfirming(false)} /> : <div className="project-actions">
        <button ref={editButton} className="primary-button" onClick={() => { setSaved(false); setError(""); setTitleInvalid(false); setEditSnapshot(task); setEditing(true); }}>Edit task</button>
        {canDelete && <button ref={deleteTrigger} className="project-secondary" onClick={() => { setError(""); setSaved(false); setConfirming(true); }}>Delete task</button>}
      </div>)}
    </>}
  </>;
}


function TaskMetadata({ task, assignee }: { task: Task; assignee: string }) {
  return <dl className="task-metadata">
    <dt>Status</dt><dd>{statuses[task.status]}</dd>
    <dt>Priority</dt><dd>{priorities[task.priority]}</dd>
    <dt>Assignee</dt><dd>{assignee}</dd>
    <dt>Due date</dt><dd>{task.dueDate ? <time dateTime={task.dueDate.slice(0, 10)}>{formatDueDate(task.dueDate)}</time> : "No due date"}</dd>
  </dl>;
}

function TaskLatestReview({ task, assignee }: { task: Task; assignee: string }) {
  return <section className="task-edit-update" aria-label="Task updated during editing">
    <p role="status">This task has a newer saved version. Your draft is unchanged.</p>
    <details>
      <summary>Review latest saved version</summary>
      <div className="task-edit-latest">
        <strong>{task.title}</strong>
        <p className="project-description">{task.description || "No description"}</p>
        <TaskMetadata task={task} assignee={assignee} />
      </div>
    </details>
    <p className="task-edit-help">To use the latest version, cancel editing and open Edit task again.</p>
  </section>;
}
