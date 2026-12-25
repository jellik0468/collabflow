import { useId } from "react";
import { ArrowUpRight, CheckCheck, ListTodo, Plus } from "lucide-react";
import { Link } from "react-router-dom";

const statusLabels = { TODO: "To do", IN_PROGRESS: "In progress", DONE: "Done" };
type OverviewTask = { id: string; title: string; status: keyof typeof statusLabels; assigneeId: string | null };

export function ProjectOverview({ tasks, assignees, archived, loading, stale, taskHref, onCreate, onViewTasks }: {
  tasks: OverviewTask[]; assignees: { id: string; name: string }[];
  archived: boolean; loading: boolean; stale: boolean;
  taskHref: (id: string) => string; onCreate: () => void; onViewTasks: () => void;
}) {
  const completionId = useId();
  const counts = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
  const preview: OverviewTask[] = [];
  for (const task of tasks) {
    counts[task.status]++;
    if (task.status !== "DONE" && preview.length < 3) preview.push(task);
  }
  const total = tasks.length;
  const open = total - counts.DONE;
  const percent = total ? Math.round(counts.DONE / total * 100) : 0;
  const stats = [{ label: "Total tasks", value: total }, ...Object.entries(statusLabels).map(([status, label]) => ({ label, value: counts[status as keyof typeof counts] }))];

  return <section className="project-overview" aria-label="Project overview" aria-busy={loading}>
    <header className="overview-heading"><h3>Project progress</h3>
      <p className="overview-caption">{stale ? "Showing the last loaded task summary." : loading ? "Updating this task summary…" : "A summary of the tasks in this project."}</p>
      {archived && <p className="overview-caption">This project is archived. Tasks are read-only.</p>}
    </header>
    <div className="stats overview-stats">{stats.map(stat => <section className="stat-card" key={stat.label} aria-label={stat.label}>
      <span>{stat.label}</span><strong>{stat.value}</strong>
    </section>)}</div>
    <div className="overview-grid">
      <section className="overview-completion" aria-label="Completion summary">
        <h4>Completion</h4>
        <p className={`overview-completion-value${total ? "" : " overview-no-progress"}`}>{total ? `${percent}% complete` : "No tasks yet"}</p>
        <p className="overview-caption" id={completionId}>{total ? `${counts.DONE} of ${total} ${total === 1 ? "task" : "tasks"} completed` : "Progress will appear when the first task is added."}</p>
        <progress className="overview-progress" value={counts.DONE} max={total || 1} aria-label="Project completion"
          aria-valuetext={total ? `${percent}% complete` : "No tasks yet"} aria-describedby={completionId} />
      </section>
      <section className="overview-work" aria-label="Task summary">
        {open ? <>
          <h4><ListTodo size={18} aria-hidden="true" />Open tasks <span className="overview-open-count">{open}</span></h4>
          <ul className="project-collection-list overview-task-list">{preview.map(task => <li key={task.id}>
            <Link to={taskHref(task.id)}><span><strong>{task.title}</strong><small>{statusLabels[task.status]} · {assignees.find(person => person.id === task.assigneeId)?.name ?? "Unassigned"}</small></span><ArrowUpRight size={16} aria-hidden="true" /></Link>
          </li>)}</ul>
          {open > preview.length && <p className="overview-caption">Showing the first {preview.length} of {open} open tasks.</p>}
          <button type="button" className="project-secondary" onClick={onViewTasks}>View task list</button>
        </> : <div className="overview-empty">
          <span className="overview-state-icon" aria-hidden="true">{total ? <CheckCheck size={22} /> : <ListTodo size={22} />}</span>
          <h4>{total ? "All tasks complete" : "Ready for the first task"}</h4>
          <p className="overview-caption">{total ? "Every task in this project is marked done." : archived ? "This archived project has no tasks to review." : "Add a task to start tracking progress and organize the work ahead."}</p>
          {total ? <button type="button" className="project-secondary" onClick={onViewTasks}>View task list</button>
            : !archived && <button type="button" className="primary-button" onClick={onCreate}><Plus size={16} aria-hidden="true" />Create first task</button>}
        </div>}
      </section>
    </div>
  </section>;
}
