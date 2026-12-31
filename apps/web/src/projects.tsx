import { apiFetch } from "./api";
import { ActionConfirmation } from "./action-confirmation";
import { useFormFeedback, useFormReturnFocus } from "./use-form-feedback";
import { useProjectSync } from "./use-project-sync";
import { ProjectTasks } from "./tasks";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Archive, FolderKanban, Plus, RefreshCw } from "lucide-react";
import { Link, matchPath, useLocation, useNavigate } from "react-router-dom";

type Project = { id: string; name: string; description: string; archivedAt: string | null };
type Workspace = { id: string; name: string; role: "OWNER" | "MEMBER" };

class ProjectRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function projectRequest<T>(workspaceId: string, path = "", options?: RequestInit): Promise<T> {
  const response = await apiFetch(`/api/workspaces/${workspaceId}/projects${path}`, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new ProjectRequestError(data?.error ?? "Could not load projects. Try again.", response.status);
  return data;
}

export function WorkspaceProjects({ workspace }: { workspace: Workspace }) {
  const location = useLocation();
  const navigate = useNavigate();
  const basePath = `/app/workspaces/${workspace.id}/projects`;
  const projectId = matchPath(`${basePath}/:projectId`, location.pathname)?.params.projectId;
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState("");
  const refreshProject = useCallback(() => setAttempt(value => value + 1), []);
  useProjectSync(workspace.id, projectId ?? "", refreshProject);
  const canManage = workspace.role === "OWNER";

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    projectRequest<{ projects: Project[] }>(workspace.id, "", { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setProjects(data.projects); setFailed(false); } })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof ProjectRequestError && [401, 403, 404].includes(error.status)) setProjects(null);
        setFailed(true);
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt, workspace.id]);

  async function save(name: string, description: string, id?: string, signal?: AbortSignal) {
    const { project } = await projectRequest<{ project: Project }>(workspace.id, id ? `/${id}` : "", {
      method: id ? "PATCH" : "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, description }),
    });
    signal?.throwIfAborted();
    setProjects(current => id ? (current ?? []).map(item => item.id === id ? project : item) : [project, ...(current ?? [])]);
    setMessage(id ? "Project updated." : "Project created.");
    if (!id) navigate(`${basePath}/${project.id}`);
  }

  async function archive(project: Project) {
    const { project: archived } = await projectRequest<{ project: Project }>(workspace.id, `/${project.id}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    setProjects(current => (current ?? []).map(item => item.id === archived.id ? archived : item));
    setMessage("Project archived.");
    navigate(basePath);
  }

  if (!projects) return <section className="panel project-load-state" aria-label="Projects" aria-busy={loading}>
    <span className="project-load-icon" aria-hidden="true"><FolderKanban size={24} /></span>
    {failed && !loading ? <>
      <h1>Projects unavailable</h1><p role="alert">Could not load projects.</p>
      <p>Check your connection and workspace access, then try again.</p>
      <button className="primary-button" onClick={refreshProject}>Try again</button>
    </> : <><h1>Projects</h1><p role="status">Loading projects…</p></>}
  </section>;

  const project = projects.find(item => item.id === projectId);
  const active = projects.filter(item => !item.archivedAt);
  const archived = projects.filter(item => item.archivedAt);
  return <>
    <div className={`project-refresh ${failed ? "project-refresh-failed" : ""}`}>
      <div>{failed ? <><p role="alert">Could not refresh projects.</p><p>Showing projects from the last successful update. Your open drafts are still here.</p></>
        : <p role="status">{loading ? "Refreshing projects…" : "Projects are up to date."}</p>}</div>
      <button className="project-secondary" aria-disabled={loading} onClick={() => { if (!loading) refreshProject(); }}><RefreshCw size={15} aria-hidden="true" />{loading ? "Refreshing…" : failed ? "Try again" : "Refresh projects"}</button>
    </div>
    {message && <p className="project-feedback" role="status">{message}</p>}
    {projectId ? project
      ? <ProjectDetails key={project.id} project={project} workspaceId={workspace.id} basePath={basePath} canManage={canManage} onSave={save} onArchive={archive} />
      : <section className="panel workspace-empty"><h1>Project unavailable</h1><Link to={basePath}>Back to projects</Link></section>
      : <ProjectCollection key={location.pathname} title={location.pathname === "/app" ? workspace.name : "Projects"}
          basePath={basePath} active={active} archived={archived} canManage={canManage} onSave={save} />}
  </>;
}

type SaveProject = (name: string, description: string, id?: string, signal?: AbortSignal) => Promise<void>;
type SubmitProject = (name: string, description: string, signal: AbortSignal) => Promise<void>;

function ProjectCollection({ title, basePath, active, archived, canManage, onSave }: {
  title: string; basePath: string; active: Project[]; archived: Project[]; canManage: boolean; onSave: SaveProject;
}) {
  const [creating, setCreating] = useState(false);
  const createTrigger = useFormReturnFocus(creating);
  return <section className="panel workspace-empty project-collection">
    <div className="project-page-heading">
      <h1>{title}</h1>
      {canManage && !creating && <button ref={createTrigger} className="primary-button" onClick={() => setCreating(true)}><Plus size={16} /> New project</button>}
    </div>
    {creating && <ProjectForm onCancel={() => setCreating(false)} onSave={async (name, description, signal) => {
      await onSave(name, description, undefined, signal);
      setCreating(false);
    }} />}
    {active.length > 0
      ? <ul className="project-collection-list">{active.map(project => <ProjectEntry key={project.id} project={project} basePath={basePath} />)}</ul>
      : <p>{archived.length ? "No active projects in this workspace." : "No projects in this workspace yet."}</p>}
    {archived.length > 0 && <details className="project-archive">
      <summary>Archived projects ({archived.length})</summary>
      <ul className="project-collection-list">{archived.map(project => <ProjectEntry key={project.id} project={project} basePath={basePath} />)}</ul>
    </details>}
  </section>;
}

function ProjectEntry({ project, basePath }: { project: Project; basePath: string }) {
  return <li><Link to={`${basePath}/${project.id}`}>
    <FolderKanban size={18} aria-hidden="true" />
    <span><strong>{project.name}</strong>{project.description && <small>{project.description}</small>}</span>
  </Link></li>;
}

function ProjectDetails({ project, workspaceId, basePath, canManage, onSave, onArchive }: {
  project: Project; workspaceId: string; basePath: string; canManage: boolean; onSave: SaveProject; onArchive: (project: Project) => Promise<void>;
}) {
  const [mode, setMode] = useState<"edit" | "archive" | null>(null);
  const editTrigger = useFormReturnFocus(mode === "edit");
  const archiveTrigger = useFormReturnFocus(mode === "archive");

  return <><section className="panel workspace-empty project-collection">
    <Link className="project-back" to={basePath}>Back to projects</Link>
    <div className="project-page-heading"><h1>{project.name}</h1>
      {canManage && !project.archivedAt && !mode && <div className="project-actions">
        <button ref={editTrigger} className="primary-button" onClick={() => setMode("edit")}>Edit project</button>
        <button ref={archiveTrigger} className="project-secondary" onClick={() => setMode("archive")}><Archive size={16} /> Archive project</button>
      </div>}
    </div>
    {project.archivedAt && <p>Archived project</p>}
    {project.description && <p className="project-description">{project.description}</p>}
    {mode === "edit" && <ProjectForm project={project} onCancel={() => setMode(null)} onSave={async (name, description, signal) => {
      await onSave(name, description, project.id, signal);
      setMode(null);
    }} />}
    {mode === "archive" && <ActionConfirmation title="Confirm project archive" description="This project will move to the archived list. Its tasks and comments will remain available to read, but further changes will be disabled." confirmLabel="Confirm archive" pendingLabel="Archiving…" failureMessage="Could not archive the project." onConfirm={() => onArchive(project)} onCancel={() => setMode(null)} />}
  </section>
    <ProjectTasks workspaceId={workspaceId} projectId={project.id} archived={Boolean(project.archivedAt)} canDelete={canManage} />
  </>;
}

function ProjectForm({ project, onSave, onCancel }: { project?: Project; onSave: SubmitProject; onCancel: () => void }) {
  const feedback = useFormFeedback();
  const { pending, error, invalid, errorId } = feedback;
  const fieldId = useId();
  const nameHint = `${fieldId}-name-hint`;
  const descriptionHint = `${fieldId}-description-hint`;
  const [nameValue, setNameValue] = useState(project?.name ?? "");
  const [descriptionValue, setDescriptionValue] = useState(project?.description ?? "");
  const saveRequest = useRef<AbortController>();
  useEffect(() => () => saveRequest.current?.abort(), []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name")).trim();
    if (!name) { feedback.fail("Enter a project name.", true); return; }
    if (!feedback.begin()) return;
    const controller = new AbortController();
    saveRequest.current = controller;
    try { await onSave(name, String(data.get("description")), controller.signal); }
    catch (error) { if (!controller.signal.aborted) feedback.fail(error instanceof Error ? error.message : "Could not save the project."); }
    finally { if (!controller.signal.aborted) feedback.finish(); }
  }

  return <form ref={feedback.form} className="project-form" onSubmit={submit} aria-busy={pending} aria-describedby={error ? errorId : undefined}>
    {error && <p ref={feedback.feedback} id={errorId} className="save-form-error" role="alert" tabIndex={-1}>{error}</p>}
    {pending && <p className="project-form-status" role="status">Saving this project. Leaving this form does not undo a save.</p>}
    <div className="project-form-field">
      <label>Project name<input ref={feedback.name} name="name" value={nameValue} required maxLength={100} disabled={pending} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : nameHint} onChange={event => { setNameValue(event.target.value); feedback.clearError(); }} /></label>
      <p id={nameHint} className="project-field-hint">{nameValue.length} / 100 characters</p>
    </div>
    <div className="project-form-field">
      <label><span>Description <small>(optional)</small></span><textarea name="description" value={descriptionValue} maxLength={1000} rows={4} disabled={pending} aria-describedby={descriptionHint} onChange={event => setDescriptionValue(event.target.value)} /></label>
      <p id={descriptionHint} className="project-field-hint">{descriptionValue.length} / 1000 characters</p>
    </div>
    <div className="project-actions">
      <button className="primary-button" aria-disabled={pending}>{pending ? "Saving…" : project ? "Save changes" : "Create project"}</button>
      <button type="button" className="project-secondary" disabled={pending} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}
