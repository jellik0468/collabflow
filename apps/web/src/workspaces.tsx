import { apiFetch } from "./api";
import { useFormFeedback, useFormReturnFocus } from "./use-form-feedback";
import { useEffect, useState, type FormEvent } from "react";

type Workspace = { id: string; name: string; role: "OWNER" | "MEMBER" };

async function workspaceRequest(path = "", options?: RequestInit) {
  const response = await apiFetch(`/api/workspaces${path}`, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(data?.error ?? "Workspaces are unavailable. Try again.");
  }
  return data;
}

export function useWorkspaces(userId: string) {
  const key = `collabflow-workspace:${userId}`;
  const [selectedId, setSelectedId] = useState(() => localStorage.getItem(key) ?? "");
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    workspaceRequest("", { signal: controller.signal })
      .then((data: { workspaces: Workspace[] }) => {
        if (!controller.signal.aborted) setWorkspaces(data.workspaces);
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);

  function selectWorkspace(id: string) {
    setSelectedId(id);
    localStorage.setItem(key, id);
  }

  async function saveWorkspace(name: string, id?: string) {
    const { workspace }: { workspace: Workspace } = await workspaceRequest(id ? `/${id}` : "", {
      method: id ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    setWorkspaces(current => id
      ? current.map(item => item.id === id ? workspace : item)
      : [...current, workspace]);
    if (!id) selectWorkspace(workspace.id);
  }

  return {
    workspaces,
    active: workspaces.find(item => item.id === selectedId) ?? workspaces.at(0),
    loading,
    error,
    retry: () => { setError(false); setLoading(true); setAttempt(value => value + 1); },
    selectWorkspace,
    saveWorkspace,
  };
}

export function WorkspaceSwitcher({ state, onSwitch, createRequest = 0 }: {
  createRequest?: number;
  state: ReturnType<typeof useWorkspaces>;
  onSwitch: () => void;
}) {
  const [mode, setMode] = useState<"create" | "rename" | null>(null);
  const [pending, setPending] = useState(false);
  const createTrigger = useFormReturnFocus(mode === "create");
  const renameTrigger = useFormReturnFocus(mode === "rename");
  const [status, setStatus] = useState("");
  const { active } = state;
  useEffect(() => {
    if (createRequest) { setMode("create"); setStatus(""); }
  }, [createRequest]);
  if (state.loading) return <p className="workspace-status" role="status">Loading workspaces…</p>;
  if (state.error) return <div className="workspace-status">
    <p role="alert">Could not load workspaces.</p>
    <button type="button" onClick={state.retry}>Try again</button>
  </div>;

  function openForm(next: typeof mode) {
    setMode(next);
    setStatus("");
  }

  return <section className="workspace-control" aria-label="Workspace management">
    <label htmlFor="workspace-switcher">Workspace</label>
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
    {mode && <WorkspaceForm key={`${mode}:${active?.id ?? ""}`} mode={mode} initialName={mode === "rename" ? active?.name : ""} onPending={setPending} onCancel={() => openForm(null)} onSave={async name => {
      await state.saveWorkspace(name, mode === "rename" ? active?.id : undefined);
      setMode(null);
      setStatus(mode === "create" ? "Workspace created." : "Workspace renamed.");
      if (mode === "create") onSwitch();
    }} />}
    {status && <p role="status">{status}</p>}
  </section>;
}

function WorkspaceForm({ mode, initialName, onSave, onCancel, onPending }: {
  mode: "create" | "rename"; initialName?: string; onSave: (name: string) => Promise<void>; onCancel: () => void; onPending: (pending: boolean) => void;
}) {
  const feedback = useFormFeedback();
  const { pending, error, invalid, errorId } = feedback;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const name = String(new FormData(event.currentTarget).get("name")).trim();
    if (!name) { feedback.fail("Enter a workspace name.", true); return; }
    if (!feedback.begin()) return;
    onPending(true);
    try { await onSave(name); }
    catch (error) { feedback.fail(error instanceof Error ? error.message : "Could not save the workspace."); }
    finally { feedback.finish(); onPending(false); }
  }
  return <form ref={feedback.form} className="workspace-form" onSubmit={submit} aria-busy={pending} aria-describedby={error ? errorId : undefined}>
    {error && <p ref={feedback.feedback} id={errorId} className="save-form-error" role="alert" tabIndex={-1}>{error}</p>}
    <label htmlFor="workspace-name">Workspace name</label>
    <input ref={feedback.name} id="workspace-name" name="name" defaultValue={initialName} maxLength={80} required disabled={pending} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} onChange={feedback.clearError} />
    <div className="workspace-actions">
      <button className="primary-button" aria-disabled={pending}>{pending ? "Saving…" : mode === "create" ? "Create workspace" : "Save name"}</button>
      <button type="button" disabled={pending} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}
