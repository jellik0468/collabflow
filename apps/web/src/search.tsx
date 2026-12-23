import { apiFetch } from "./api";
import { focusFeedback } from "./focus-feedback";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, FolderKanban, ListTodo, Search, SearchX, X } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

type Workspace = { id: string; name: string };
type Results = {
  projects: { id: string; name: string; description: string }[];
  tasks: { id: string; title: string; status: string; project: { id: string; name: string } }[];
  moreProjects: boolean; moreTasks: boolean;
};
type SearchState = { query: string; data: Results | null; failed: boolean; loading: boolean; retry: boolean };
const statuses: Record<string, string> = { TODO: "To do", IN_PROGRESS: "In progress", DONE: "Done" };

function SearchForm({ initialQuery = "", pendingQuery = null, feedbackId, onSearch }: {
  initialQuery?: string; pendingQuery?: string | null; feedbackId?: string; onSearch: (query: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [error, setError] = useState(false);
  const [value, setValue] = useState(initialQuery);
  useEffect(() => { setValue(initialQuery); setError(false); }, [initialQuery]);
  const pending = pendingQuery !== null && value.trim() === pendingQuery;
  return <form className="workspace-search-form" role="search" aria-busy={pendingQuery !== null} aria-describedby={feedbackId} onSubmit={(event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = String(new FormData(event.currentTarget).get("q")).trim();
    if (query.length < 2 || query.length > 100) { setError(true); input.current?.focus(); return; }
    setError(false);
    if (query !== pendingQuery) onSearch(query);
  }}>
    <label>Search projects and tasks<input ref={input} name="q" type="search" minLength={2} maxLength={100} required
      aria-invalid={error || undefined} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
      onChange={event => { setValue(event.target.value); setError(false); }} value={value} /></label>
    <button className="primary-button" aria-disabled={pending}><Search size={16} aria-hidden="true" />{pending ? "Searching…" : "Search"}</button>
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
  const [result, setResult] = useState<SearchState>({ query: "", data: null, failed: false, loading: false, retry: false });
  const pendingQuery = useRef<string | null>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const restoreFocus = useRef(false);
  const feedbackId = useId();
  const data = result.query === query ? result.data : null;
  const failed = result.query === query && result.failed;
  const loading = valid && (result.query !== query || result.loading);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    pendingQuery.current = valid ? query : null;
    setResult(current => ({ query, data: null, failed: false, loading: valid, retry: current.query === query && current.retry }));
    if (valid) apiFetch(`/api/workspaces/${workspace.id}/search?q=${encodeURIComponent(query)}`, { cache: "no-store", signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error("Search failed"); return response.json() as Promise<Results>; })
      .then(data => {
        if (!controller.signal.aborted) { pendingQuery.current = null; setResult({ query, data, failed: false, loading: false, retry: false }); }
      })
      .catch(() => {
        if (!controller.signal.aborted) { pendingQuery.current = null; setResult({ query, data: null, failed: true, loading: false, retry: false }); }
      });
    return () => controller.abort();
  }, [workspace.id, query, valid, attempt]);
  useEffect(() => {
    if (loading || !restoreFocus.current) return;
    if (document.activeElement === document.body || document.activeElement === retryButton.current) focusFeedback(feedback.current);
    restoreFocus.current = false;
  }, [loading, result]);
  function search(q: string, retry = false) {
    if (pendingQuery.current === q) return;
    restoreFocus.current = retry && document.activeElement === retryButton.current;
    pendingQuery.current = q;
    setResult({ query: q, data: null, failed: false, loading: true, retry });
    if (q === query) setAttempt(value => value + 1);
    else setParams({ q });
  }
  const projectsPath = `/app/workspaces/${workspace.id}/projects`;
  const empty = data && !data.projects.length && !data.tasks.length;
  return <section className="panel workspace-empty search-results">
    <header className="search-page-heading"><h1>Search</h1><p>Find work in <strong>{workspace.name}</strong>. Archived projects are excluded.</p></header>
    <SearchForm initialQuery={query} pendingQuery={loading ? query : null} feedbackId={failed ? feedbackId : undefined} onSearch={q => search(q)} />
    {!valid || failed || !data || empty ? <div className="search-state">
      <span className="search-state-icon" aria-hidden="true">{empty ? <SearchX size={24} /> : <Search size={24} />}</span>
      {!valid ? <><h2>Find your next task</h2><p>Enter between 2 and 100 characters to search.</p></>
        : failed ? <><h2>Search unavailable</h2><p ref={feedback} id={feedbackId} role="alert" tabIndex={-1}>Could not search this workspace.</p><p>Your query is still in the form. Check your connection and try again.</p></>
        : !data ? <><h2>Searching your workspace</h2><p role="status">Searching for “{query}”…</p></>
        : <><h2>No matching work</h2><p ref={feedback} tabIndex={-1} role="status">No results for “{query}”.</p><p>Try a shorter phrase or a different project or task name.</p></>}
      {(failed || (loading && result.retry)) && <button ref={retryButton} className="project-secondary" aria-disabled={loading} onClick={() => search(query, true)}>{loading ? "Retrying…" : "Try again"}</button>}
    </div> : <>
      <p ref={feedback} tabIndex={-1} className="search-summary" role="status">Results for “{query}” · Showing {data.projects.length} {data.projects.length === 1 ? "project" : "projects"} and {data.tasks.length} {data.tasks.length === 1 ? "task" : "tasks"}.</p>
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
