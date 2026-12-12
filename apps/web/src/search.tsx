import { apiFetch } from "./api";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, FolderKanban, ListTodo, Search, SearchX, X } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

type Workspace = { id: string; name: string };
type Results = {
  projects: { id: string; name: string; description: string }[];
  tasks: { id: string; title: string; status: string; project: { id: string; name: string } }[];
  moreProjects: boolean; moreTasks: boolean;
};
const statuses: Record<string, string> = { TODO: "To do", IN_PROGRESS: "In progress", DONE: "Done" };

function SearchForm({ initialQuery = "", onSearch }: { initialQuery?: string; onSearch: (query: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [error, setError] = useState(false);
  const [value, setValue] = useState(initialQuery);
  useEffect(() => { setValue(initialQuery); setError(false); }, [initialQuery]);
  return <form className="workspace-search-form" role="search" onSubmit={(event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = String(new FormData(event.currentTarget).get("q")).trim();
    if (query.length < 2 || query.length > 100) { setError(true); input.current?.focus(); return; }
    setError(false);
    onSearch(query);
  }}>
    <label>Search projects and tasks<input ref={input} name="q" type="search" minLength={2} maxLength={100} required
      aria-invalid={error || undefined} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
      onChange={event => { setValue(event.target.value); setError(false); }} value={value} /></label>
    <button className="primary-button"><Search size={16} aria-hidden="true" />Search</button>
    <p className="search-form-hint" id={`${id}-hint`}>Use 2–100 characters. Search by project name, task title or description.</p>
    {error && <p className="search-form-error" id={`${id}-error`} role="alert">Enter between 2 and 100 characters to search.</p>}
  </form>;
}

export function WorkspaceSearchButton({ workspace }: { workspace: Workspace }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  function openSearch() {
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !document.querySelector('dialog[open], [aria-modal="true"]')) {
        event.preventDefault();
        openSearch();
      }
    };
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, []);
  return <>
    <button className="icon-button" aria-label="Search workspace" title="Search workspace (Ctrl+K)" onClick={openSearch}><Search size={19} /></button>
    <dialog ref={dialog} className="workspace-search-dialog" aria-labelledby="workspace-search-title">
      <div className="project-page-heading"><h2 id="workspace-search-title">Search {workspace.name}</h2>
        <button className="icon-button" aria-label="Close search" onClick={() => dialog.current?.close()}><X size={19} /></button></div>
      <SearchForm onSearch={query => {
        dialog.current?.close();
        navigate(`/app/workspaces/${workspace.id}/search?q=${encodeURIComponent(query)}`);
      }} />
    </dialog>
  </>;
}

export function WorkspaceSearch({ workspace }: { workspace: Workspace }) {
  const [params, setParams] = useSearchParams();
  const query = (params.get("q") ?? "").trim();
  const valid = query.length >= 2 && query.length <= 100;
  const [result, setResult] = useState<{ query: string; data: Results | null; failed: boolean }>({ query: "", data: null, failed: false });
  const data = result.query === query ? result.data : null;
  const failed = result.query === query && result.failed;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setResult({ query, data: null, failed: false });
    if (valid) apiFetch(`/api/workspaces/${workspace.id}/search?q=${encodeURIComponent(query)}`, { cache: "no-store", signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error("Search failed"); return response.json() as Promise<Results>; })
      .then(data => { if (!controller.signal.aborted) setResult({ query, data, failed: false }); })
      .catch(() => { if (!controller.signal.aborted) setResult({ query, data: null, failed: true }); });
    return () => controller.abort();
  }, [workspace.id, query, valid, attempt]);
  const projectsPath = `/app/workspaces/${workspace.id}/projects`;
  const empty = data && !data.projects.length && !data.tasks.length;
  return <section className="panel workspace-empty search-results">
    <header className="search-page-heading"><h1>Search</h1><p>Find work in <strong>{workspace.name}</strong>. Archived projects are excluded.</p></header>
    <SearchForm initialQuery={query} onSearch={q => {
      if (q === query) setAttempt(value => value + 1);
      else setParams({ q });
    }} />
    {!valid || failed || !data || empty ? <div className="search-state">
      <span className="search-state-icon" aria-hidden="true">{empty ? <SearchX size={24} /> : <Search size={24} />}</span>
      {!valid ? <><h2>Find your next task</h2><p>Enter between 2 and 100 characters to search.</p></>
        : failed ? <><h2>Search unavailable</h2><p role="alert">Could not search this workspace.</p><p>Your query is still in the form. Check your connection and try again.</p>
          <button className="project-secondary" onClick={() => setAttempt(value => value + 1)}>Try again</button></>
        : !data ? <><h2>Searching your workspace</h2><p role="status">Searching for “{query}”…</p></>
        : <><h2>No matching work</h2><p role="status">No results for “{query}”.</p><p>Try a shorter phrase or a different project or task name.</p></>}
    </div> : <>
      <p className="search-summary" role="status">Results for “{query}” · Showing {data.projects.length} {data.projects.length === 1 ? "project" : "projects"} and {data.tasks.length} {data.tasks.length === 1 ? "task" : "tasks"}.</p>
      <div className="search-results-grid">
        {data.projects.length > 0 && <section className="search-result-group" aria-label="Project search results"><h2><FolderKanban size={18} aria-hidden="true" />Projects <span>{data.projects.length}</span></h2>
          <ul className="project-collection-list">{data.projects.map(project => <li key={project.id}><Link to={`${projectsPath}/${project.id}`}>
            <span><strong>{project.name}</strong>{project.description && <small>{project.description}</small>}</span><ArrowUpRight size={16} aria-hidden="true" />
          </Link></li>)}</ul>
          {data.moreProjects && <p className="search-limit">Showing the first 10 projects. Refine your search for more specific results.</p>}
        </section>}
        {data.tasks.length > 0 && <section className="search-result-group" aria-label="Task search results"><h2><ListTodo size={18} aria-hidden="true" />Tasks <span>{data.tasks.length}</span></h2>
          <ul className="project-collection-list">{data.tasks.map(task => <li key={task.id}><Link to={`${projectsPath}/${task.project.id}?task=${task.id}`}>
            <span><strong>{task.title}</strong><small>{task.project.name} · {statuses[task.status]}</small></span><ArrowUpRight size={16} aria-hidden="true" />
          </Link></li>)}</ul>
          {data.moreTasks && <p className="search-limit">Showing the first 25 tasks. Refine your search for more specific results.</p>}
        </section>}
      </div>
    </>}
  </section>;
}
