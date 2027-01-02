import { apiFetch } from "./api";
import { useFormFeedback, useFormReturnFocus } from "./use-form-feedback";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useLocation } from "react-router-dom";
import { RefreshCw } from "lucide-react";

type Workspace = { id: string; name: string; role: "OWNER" | "MEMBER" };
class WorkspaceRequestError extends Error {
  constructor(message: string, readonly status: number, readonly savedWorkspaceId?: string) { super(message); }
}

async function workspaceRequest(path = "", options?: RequestInit) {
  const response = await apiFetch(`/api/workspaces${path}`, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new WorkspaceRequestError(data?.error ?? "Workspaces are unavailable. Try again.", response.status, data?.savedWorkspaceId);
  return data;
}

export function useWorkspaces(userId: string) {
  const key = `collabflow-workspace:${userId}`;
  const [selectedId, setSelectedId] = useState(() => localStorage.getItem(key) ?? "");
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const [refreshFeedback, setRefreshFeedback] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const loaded = useRef(false);
  const reading = useRef<AbortController>();
  const readingNow = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; reading.current?.abort(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    reading.current = controller;
    readingNow.current = true;
    setRefreshing(true);
    workspaceRequest("", { signal: controller.signal })
      .then((data: { workspaces: Workspace[] }) => {
        if (controller.signal.aborted) return;
        setWorkspaces(data.workspaces);
        loaded.current = true;
        setError(false);
        setRefreshError(false);
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof WorkspaceRequestError && error.status === 401) setWorkspaces([]);
        if (loaded.current) setRefreshError(true);
        else setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          readingNow.current = false;
          setRefreshing(false);
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [attempt]);

  function refresh(force = false) {
    if (readingNow.current && !force) return;
    reading.current?.abort();
    readingNow.current = true;
    setRefreshing(true);
    setRefreshError(false);
    setRefreshFeedback(true);
    if (!loaded.current) { setError(false); setLoading(true); }
    setAttempt(value => value + 1);
  }

  function selectWorkspace(id: string) {
    setSelectedId(id);
    localStorage.setItem(key, id);
  }

  async function saveWorkspace(name: string, id?: string, signal?: AbortSignal, creationKey?: string) {
    try {
      const { workspace }: { workspace: Workspace } = await workspaceRequest(id ? `/${id}` : "", {
        method: id ? "PATCH" : "POST",
        signal,
        headers: { "Content-Type": "application/json", ...(!id && creationKey && { "Idempotency-Key": creationKey }) },
        body: JSON.stringify({ name }),
      });
      signal?.throwIfAborted();
      // A read started before this write cannot replace its confirmed metadata.
      reading.current?.abort();
      readingNow.current = false;
      setRefreshing(false);
      setRefreshError(false);
      setRefreshFeedback(false);
      setWorkspaces(current => id
        ? current.map(item => item.id === id ? workspace : item)
        : [...current.filter(item => item.id !== workspace.id), workspace]);
      if (!id) selectWorkspace(workspace.id);
      return workspace;
    } catch (error) {
      // Aborting the browser wait does not undo a server write. Reconcile the list
      // without selecting a workspace or navigating away from the user's new view.
      if (signal?.aborted && alive.current) refresh(true);
      throw error;
    }
  }

  async function openSavedWorkspace(id: string, signal: AbortSignal) {
    const { workspaces: confirmed }: { workspaces: Workspace[] } = await workspaceRequest("", { signal });
    signal.throwIfAborted();
    const workspace = confirmed.find(item => item.id === id);
    if (!workspace) throw new WorkspaceRequestError("Workspace unavailable. Cancel this form and refresh your workspaces.", 404);
    reading.current?.abort();
    readingNow.current = false;
    setRefreshing(false);
    setRefreshError(false);
    setRefreshFeedback(false);
    setWorkspaces(confirmed);
    selectWorkspace(id);
    return workspace;
  }

  return {
    workspaces,
    active: workspaces.find(item => item.id === selectedId) ?? workspaces.at(0),
    loading, error, refreshing, refreshError, refreshFeedback,
    retry: () => refresh(),
    refresh: () => refresh(),
    selectWorkspace,
    saveWorkspace,
    openSavedWorkspace,
  };
}

type Editor = { mode: "create" | "rename"; locationKey: string; workspaceId?: string; revision: number };

export function WorkspaceSwitcher({ state, onSwitch, createRequest = 0 }: {
  createRequest?: number;
  state: ReturnType<typeof useWorkspaces>;
  onSwitch: () => void;
}) {
  const location = useLocation();
  const [editor, setEditor] = useState<Editor | null>(null);
  const revision = useRef(0);
  const [saving, setSaving] = useState(false);
  const { active } = state;
  const currentEditor = editor && editor.locationKey === location.key
    && (editor.mode === "create" || (editor.workspaceId === active?.id && active?.role === "OWNER")) ? editor : null;
  const mode = currentEditor?.mode;
  const pending = Boolean(currentEditor) && saving;
  const createTrigger = useFormReturnFocus(editor?.mode === "create");
  const renameTrigger = useFormReturnFocus(editor?.mode === "rename");
  const [status, setStatus] = useState<{ workspaceId: string; message: string }>();
  const refreshErrorId = useId();

  function openForm(next: Editor["mode"] | null) {
    setEditor(next ? { mode: next, locationKey: location.key, workspaceId: active?.id, revision: ++revision.current } : null);
    setStatus(undefined);
    setSaving(false);
  }
  useEffect(() => {
    if (createRequest) openForm("create");
  }, [createRequest]);
  useEffect(() => {
    if (editor && !currentEditor) setEditor(null);
  }, [editor, currentEditor]);

  if (state.loading) return <p className="workspace-status" role="status">Loading workspaces…</p>;
  if (state.error) return <div className="workspace-status">
    <p role="alert">Could not load workspaces.</p>
    <button type="button" onClick={state.retry}>Try again</button>
  </div>;

  return <section className="workspace-control" aria-label="Workspace management">
    <div className="workspace-control-heading">
      <label htmlFor="workspace-switcher">Workspace</label>
      <button type="button" className="workspace-refresh-button" aria-label="Refresh workspaces" title={state.refreshing ? "Refreshing workspaces…" : state.refreshError ? "Retry workspace refresh" : "Refresh workspaces"} aria-disabled={state.refreshing} aria-describedby={state.refreshError ? refreshErrorId : undefined} onClick={() => { if (!state.refreshing) state.refresh(); }}>
        <RefreshCw size={14} aria-hidden="true" />
      </button>
    </div>
    <select id="workspace-switcher" value={active?.id ?? ""} disabled={pending} onChange={event => {
      state.selectWorkspace(event.target.value);
      openForm(null);
      onSwitch();
    }}>
      <option value="" disabled>Choose a workspace</option>
      {state.workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
    </select>
    <div className="workspace-actions">
      <button ref={createTrigger} type="button" disabled={pending} onClick={() => openForm("create")}>New workspace</button>
      {active?.role === "OWNER" && <button ref={renameTrigger} type="button" disabled={pending} onClick={() => openForm("rename")}>Rename</button>}
    </div>
    {currentEditor && <WorkspaceForm key={currentEditor.revision} mode={currentEditor.mode} initialName={mode === "rename" ? active?.name : ""} onPending={setSaving} onCancel={() => openForm(null)} onSave={async (name, signal, creationKey) => {
      const workspace = await state.saveWorkspace(name, currentEditor.mode === "rename" ? currentEditor.workspaceId : undefined, signal, creationKey);
      setEditor(null);
      setStatus({ workspaceId: workspace.id, message: currentEditor.mode === "create" ? "Workspace created." : "Workspace renamed." });
      if (currentEditor.mode === "create") onSwitch();
    }} onOpenSaved={async (id, signal) => {
      const workspace = await state.openSavedWorkspace(id, signal);
      setEditor(null);
      setStatus({ workspaceId: workspace.id, message: "Saved workspace opened." });
      onSwitch();
    }} />}
    {status && status.workspaceId === active?.id && <p role="status">{status.message}</p>}
    {state.refreshFeedback && <div className={`workspace-refresh ${state.refreshError ? "workspace-refresh-failed" : ""}`}>
      {state.refreshError ? <p id={refreshErrorId} role="alert">Could not refresh workspaces.</p>
        : <p role="status">{state.refreshing ? "Refreshing workspaces…" : "Workspaces are up to date."}</p>}
      {state.refreshError && <p>Your last loaded workspaces and open draft are kept.</p>}
    </div>}
  </section>;
}

function WorkspaceForm({ mode, initialName, onSave, onCancel, onPending, onOpenSaved }: {
  mode: "create" | "rename"; initialName?: string; onSave: (name: string, signal: AbortSignal, creationKey?: string) => Promise<void>; onOpenSaved: (id: string, signal: AbortSignal) => Promise<void>; onCancel: () => void; onPending: (pending: boolean) => void;
}) {
  const feedback = useFormFeedback();
  const { pending, error, invalid, errorId } = feedback;
  const [name, setName] = useState(initialName ?? "");
  const hintId = useId();
  const creationKey = useRef<string>();
  const [uncertain, setUncertain] = useState(false);
  const [savedId, setSavedId] = useState<string>();
  const [gone, setGone] = useState(false);
  const saveRequest = useRef<AbortController>();
  // End the old form's browser wait during the navigation commit, before a late
  // response can select a workspace or route back to the dashboard.
  useLayoutEffect(() => () => { saveRequest.current?.abort(); onPending(false); }, [onPending]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || savedId || gone) return;
    const value = String(new FormData(event.currentTarget).get("name")).trim();
    if (!value) { feedback.fail("Enter a workspace name.", true); return; }
    if (!feedback.begin()) return;
    const controller = new AbortController();
    saveRequest.current = controller;
    onPending(true);
    try {
      if (mode === "create") creationKey.current ??= crypto.randomUUID();
      await onSave(value, controller.signal, creationKey.current);
    } catch (error) {
      if (!controller.signal.aborted) {
        feedback.fail(error instanceof Error ? error.message : "Could not save the workspace.");
        if (mode === "create") {
          setUncertain(!(error instanceof WorkspaceRequestError) || error.status >= 500);
          setSavedId(error instanceof WorkspaceRequestError ? error.savedWorkspaceId : undefined);
          setGone(error instanceof WorkspaceRequestError && error.status === 410);
        }
      }
    }
    finally { if (!controller.signal.aborted) { feedback.finish(); onPending(false); } }
  }
  async function openSaved() {
    if (!savedId || !feedback.begin()) return;
    const controller = new AbortController();
    saveRequest.current = controller;
    onPending(true);
    try { await onOpenSaved(savedId, controller.signal); }
    catch (error) { if (!controller.signal.aborted) feedback.fail(error instanceof Error ? error.message : "Could not open the saved workspace."); }
    finally { if (!controller.signal.aborted) { feedback.finish(); onPending(false); } }
  }
  return <form ref={feedback.form} className="workspace-form" onSubmit={submit} aria-busy={pending} aria-describedby={error ? errorId : undefined}>
    {error && <p ref={feedback.feedback} id={errorId} className="save-form-error" role="alert" tabIndex={-1}>{error}</p>}
    {mode === "create" && !pending && (uncertain || savedId || gone) && <section className="workspace-create-recovery" aria-label="Workspace creation recovery">
      <p role="status">{savedId ? "Your revised draft is kept. Open the saved workspace to review its confirmed name."
        : gone ? "The saved workspace was removed. Cancel this form to start a separate workspace."
        : "Your draft is kept. Retry to confirm the same workspace."}</p>
      {savedId && <button type="button" onClick={openSaved}>Open saved workspace</button>}
      {savedId && <p>To create a separate workspace, cancel this form and start a new one.</p>}
    </section>}
    {pending && <p className="workspace-form-help" role="status">{savedId ? "Opening the saved workspace…" : "Saving this workspace. Leaving this form does not undo a save."}</p>}
    <label htmlFor="workspace-name">Workspace name</label>
    <input ref={feedback.name} id="workspace-name" name="name" value={name} maxLength={80} required disabled={pending} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : hintId} onChange={event => { setName(event.target.value); feedback.clearError(); }} />
    <p id={hintId} className="workspace-field-hint">{name.length} / 80 characters</p>
    <div className="workspace-actions">
      {!savedId && !gone && <button className="primary-button" aria-disabled={pending}>{pending ? "Saving…" : mode === "rename" ? "Save name" : uncertain ? "Retry creation" : "Create workspace"}</button>}
      <button type="button" disabled={pending} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}
