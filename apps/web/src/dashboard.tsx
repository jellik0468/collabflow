import { CompletionProgress } from "./completion-progress";
import { formatDueDate } from "./date-format";
import { apiFetch } from "./api";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { focusFeedback } from "./focus-feedback";
import { Link } from "react-router-dom";
import { ArrowUpRight, CheckCheck, FolderKanban, RefreshCw } from "lucide-react";

type Dashboard = {
  summary: { totalTasks: number; completedTasks: number; inProgressTasks: number; activeProjects: number; assignedOpenTasks: number; completionRate: number };
  projects: { id: string; name: string; taskCount: number; completedCount: number }[];
  assignedTasks: { id: string; title: string; status: "TODO" | "IN_PROGRESS"; priority: "LOW" | "MEDIUM" | "HIGH";
    dueDate: string | null; project: { id: string; name: string } }[];
};
const priorities = { LOW: "Low", MEDIUM: "Medium", HIGH: "High" };

export function WorkspaceDashboard({ workspace, myTasks = false }: {
  workspace: { id: string; name: string }; myTasks?: boolean;
}) {
  const [data, setData] = useState<Dashboard | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(true);
  const manualControl = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const error = useRef<HTMLParagraphElement>(null);
  const errorId = useId();
  const progressId = useId();
  const refresh = useCallback(() => {
    if (pending.current) return false;
    pending.current = true;
    setLoading(true);
    setAttempt(value => value + 1);
    return true;
  }, []);
  const load = (control: HTMLButtonElement) => {
    if (refresh()) manualControl.current = control;
  };
  useEffect(() => {
    const resume = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [refresh]);
  useEffect(() => {
    const controller = new AbortController();
    pending.current = true;
    setLoading(true);
    apiFetch(`/api/workspaces/${workspace.id}/dashboard`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) {
          // Never retain workspace content after authentication or access is denied.
          if ([401, 403, 404].includes(response.status) && !controller.signal.aborted) setData(null);
          throw new Error("Dashboard unavailable");
        }
        return response.json() as Promise<Dashboard>;
      }).then(result => { if (!controller.signal.aborted) { setData(result); setFailed(false); } })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => {
        if (!controller.signal.aborted) { pending.current = false; setLoading(false); }
      });
    return () => controller.abort();
  }, [workspace.id, attempt]);
  useEffect(() => {
    const control = manualControl.current;
    if (loading || !control) return;
    manualControl.current = null;
    if (document.activeElement === control || document.activeElement === document.body) {
      focusFeedback(failed ? error.current : heading.current);
    }
  }, [loading, failed, data]);
  const projectsPath = `/app/workspaces/${workspace.id}/projects`;
  if (!data) return <section className="panel dashboard-state" aria-label={myTasks ? "My tasks dashboard" : "Workspace dashboard"} aria-busy={loading}>
    <div className="dashboard-state-icon" aria-hidden="true"><RefreshCw size={24} /></div>
    {failed && !loading ? <>
      <h1 ref={heading} tabIndex={-1}>{myTasks ? "My tasks unavailable" : "Dashboard unavailable"}</h1>
      <p role="alert" ref={error} id={errorId} tabIndex={-1}>{myTasks ? "Could not load your assigned tasks." : "Could not load your workspace dashboard."}</p>
      <p>Your work is still saved. Check your connection and try again.</p>
    </> : <p role="status">Loading your workspace dashboard…</p>}
    {failed && <button className="primary-button" aria-disabled={loading} aria-describedby={!loading ? errorId : undefined}
      onClick={event => load(event.currentTarget)}>{loading ? "Retrying dashboard…" : "Try again"}</button>}
  </section>;
  const { summary, projects, assignedTasks } = data;
  const stats = [
    { label: "Total tasks", value: summary.totalTasks, detail: "In active projects" },
    { label: "In progress", value: summary.inProgressTasks, detail: "Currently active" },
    { label: "Completed", value: summary.completedTasks, detail: `${summary.completionRate}% completion` },
    { label: "Active projects", value: summary.activeProjects, detail: "Across this workspace" },
  ];
  return <section className="dashboard-view" aria-label={myTasks ? "My tasks dashboard" : "Workspace dashboard"} aria-busy={loading}>
    <div className="page-heading dashboard-page-heading"><div><h1 ref={heading} tabIndex={-1}>{myTasks ? "My tasks" : workspace.name}</h1>
      <p>{myTasks ? "Your open tasks in this workspace." : "Your workspace at a glance."}</p></div>
      <button className="project-secondary" aria-disabled={loading} aria-describedby={failed ? errorId : undefined} onClick={event => load(event.currentTarget)}><RefreshCw size={16} aria-hidden="true" />{loading ? "Refreshing…" : failed ? "Try again" : "Refresh dashboard"}</button>
    </div>
    <div className="dashboard-refresh-feedback">{failed ? <>
      <p role="alert" ref={error} id={errorId} tabIndex={-1}>{myTasks ? "Could not refresh your tasks." : "Could not refresh dashboard."}</p>
      <p>Showing data from the last successful update.</p>
    </> : <p role="status">{loading ? "Refreshing dashboard…" : "Dashboard is up to date."}</p>}</div>
    {!myTasks && <div className="stats">{stats.map(stat => <section className="stat-card" aria-label={stat.label} key={stat.label}>
      <span>{stat.label}</span><strong>{stat.value}</strong><small>{stat.detail}</small>
    </section>)}</div>}
    <div className={myTasks ? "assigned-page" : "dashboard-grid"}>
      <section className="panel dashboard-section" aria-label="Assigned tasks">
        <div className="panel-heading"><h2>Assigned to you</h2><span>{summary.assignedOpenTasks} open</span></div>
        {assignedTasks.length ? <ul className="dashboard-task-list">{assignedTasks.map(task => <li key={task.id}>
          <Link to={`${projectsPath}/${task.project.id}?task=${task.id}`}>
            <span><strong>{task.title}</strong><small>{task.project.name} · {task.status === "TODO" ? "To do" : "In progress"}
              {task.dueDate && <> · Due <time dateTime={task.dueDate.slice(0, 10)}>{formatDueDate(task.dueDate)}</time></>}</small></span>
            <span className={`priority ${task.priority.toLowerCase()}`}>{priorities[task.priority]}</span>
          </Link>
        </li>)}</ul> : <div className="dashboard-empty">
          <div className="dashboard-state-icon" aria-hidden="true"><CheckCheck size={24} /></div>
          <h3>No open tasks assigned to you.</h3>
          <p>{summary.totalTasks ? "Browse your projects to pick up the next task." : "Add tasks to a project and assign them to yourself to see them here."}</p>
          <Link className="project-secondary" to={projectsPath}>Browse projects <ArrowUpRight size={15} aria-hidden="true" /></Link>
        </div>}
        {summary.assignedOpenTasks > assignedTasks.length && <p className="dashboard-caption">Showing the first 10 open tasks, ordered by due date.</p>}
      </section>
      {!myTasks && <section className="panel dashboard-section" aria-label="Active project list">
        <div className="panel-heading"><h2>Active projects</h2><Link to={projectsPath}>View all <ArrowUpRight size={13} /></Link></div>
        {projects.length ? <ul className="dashboard-task-list dashboard-project-list">{projects.map(project => {
          const descriptionId = `${progressId}-${project.id}`;
          const percent = project.taskCount ? Math.round(project.completedCount / project.taskCount * 100) : null;
          return <li key={project.id}>
            <Link to={`${projectsPath}/${project.id}`}>
              <FolderKanban size={18} aria-hidden="true" /><span><strong>{project.name}</strong></span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
            <div className="dashboard-progress-summary">
              <span id={descriptionId}>{project.taskCount
                ? `${project.completedCount} of ${project.taskCount} ${project.taskCount === 1 ? "task" : "tasks"} completed`
                : "Add the first task to start tracking progress."}</span>
              <span className="dashboard-progress-value" aria-hidden="true">{percent === null ? "No tasks yet" : `${percent}%`}</span>
            </div>
            <CompletionProgress className="dashboard-progress" completed={project.completedCount} total={project.taskCount}
              label={`Completion for ${project.name}`} describedBy={descriptionId} />
          </li>;
        })}</ul> : <div className="dashboard-empty">
          <div className="dashboard-state-icon" aria-hidden="true"><FolderKanban size={24} /></div>
          <h3>No projects in this workspace yet.</h3>
          <p>Give your next idea a home. Create a project, then organize the work into tasks.</p>
          <Link className="primary-button" to={projectsPath}>Open projects <ArrowUpRight size={15} aria-hidden="true" /></Link>
        </div>}
        {summary.activeProjects > projects.length && <p className="dashboard-caption">Showing the 8 most recently updated projects.</p>}
      </section>}
    </div>
  </section>;
}
