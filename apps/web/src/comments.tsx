import { formatTimestamp } from "./date-format";
import { apiFetch } from "./api";
import { ActionConfirmation } from "./action-confirmation";
import { focusFeedback } from "./focus-feedback";
import { useFormReturnFocus } from "./use-form-feedback";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useProjectSync } from "./use-project-sync";

type Comment = { id: string; body: string; createdAt: string; author: { id: string; name: string } };
type CommentPage = { comments: Comment[]; viewerId: string; nextCursor: string | null };

async function commentRequest<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await apiFetch(url, { cache: "no-store", ...options });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? "Comments are unavailable. Try again.");
  return data;
}

export function TaskComments({ workspaceId, projectId, taskId, archived }: {
  workspaceId: string; projectId: string; taskId: string; archived: boolean;
}) {
  const endpoint = `/api/workspaces/${workspaceId}/projects/${projectId}/tasks/${taskId}/comments`;
  const [data, setData] = useState<CommentPage | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [body, setBody] = useState("");
  const [pending, setPending] = useState<"post" | "delete" | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const writing = useRef(false);
  const restoreAfterDelete = useRef(false);
  const hintId = useId();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const refresh = useCallback(() => setAttempt(value => value + 1), []);
  useProjectSync(workspaceId, projectId, refresh);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    async function load() {
      let result: CommentPage = await commentRequest(endpoint, { signal: controller.signal });
      for (let page = 1; page < pages && result.nextCursor; page++) {
        const older: CommentPage = await commentRequest(`${endpoint}?before=${encodeURIComponent(result.nextCursor)}`, { signal: controller.signal });
        result = { ...older, comments: [...older.comments, ...result.comments] };
      }
      if (!controller.signal.aborted) { setData(result); setLoadError(false); }
    }
    load().catch(() => { if (!controller.signal.aborted) { setLoadError(true); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint, pages, attempt]);

  useEffect(() => {
    if (!pending && notice === "Comment added.") textarea.current?.focus();
    if (!pending && restoreAfterDelete.current) {
      restoreAfterDelete.current = false;
      if (document.activeElement === document.body) focusFeedback(textarea.current ?? heading.current);
    }
  }, [pending, notice]);

  useEffect(() => {
    if (pending || !confirming || !data || data.comments.some(comment => comment.id === confirming)) return;
    // A collaborator may remove the open confirmation's row before we act.
    setConfirming(null);
    setNotice("This comment is no longer available.");
    if (document.activeElement === document.body) focusFeedback(textarea.current ?? heading.current);
  }, [confirming, data, pending]);

  async function post(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (writing.current) return;
    if (!body.trim()) { setError("Enter a comment."); return; }
    writing.current = true;
    setPending("post");
    setError("");
    setNotice("");
    try {
      const { comment } = await commentRequest<{ comment: Comment }>(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body }),
      });
      setData(current => current && ({ ...current, comments: current.comments.some(item => item.id === comment.id) ? current.comments : [...current.comments, comment] }));
      setBody("");
      setNotice("Comment added.");
      refresh();
    } catch (error) { setError(error instanceof Error ? error.message : "Could not post comment."); }
    finally { writing.current = false; setPending(null); }
  }

  async function remove(id: string) {
    if (writing.current) return;
    writing.current = true;
    setPending("delete");
    setError("");
    setNotice("");
    try {
      await commentRequest(`${endpoint}/${id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: "{}" });
      const active = document.activeElement;
      restoreAfterDelete.current = active === document.body || (active instanceof HTMLElement && active.closest("[data-comment-id]")?.getAttribute("data-comment-id") === id);
      setData(current => current && ({ ...current, comments: current.comments.filter(item => item.id !== id) }));
      setConfirming(null);
      setNotice("Comment deleted.");
      refresh();
    } finally { writing.current = false; setPending(null); }
  }

  return <section className="task-comments" aria-labelledby="task-comments-title">
    <h3 ref={heading} id="task-comments-title" tabIndex={-1}>Comments</h3>
    {loadError && <div className="comment-load-feedback"><p role="alert">Could not load comments.</p>
      {data && <p>Showing the last loaded conversation. Your draft is still in the form.</p>}
      <button className="project-secondary" disabled={loading} onClick={refresh}>Retry comments</button></div>}
    {!data ? !loadError && <p role="status">Loading comments…</p> : <>
        {data.nextCursor && <button className="project-secondary" disabled={loading} onClick={() => setPages(value => value + 1)}>Load older comments</button>}
        {data.comments.length ? <ol className="comment-list">{data.comments.map(comment => <CommentEntry key={comment.id} comment={comment} canDelete={!archived && comment.author.id === data.viewerId}
          confirming={confirming === comment.id} pending={Boolean(pending)}
          onOpen={() => { setError(""); setNotice(""); setConfirming(comment.id); }} onCancel={() => setConfirming(null)} onDelete={() => remove(comment.id)} />)}</ol> : <p>No comments yet.</p>}
      </>}
    {error && <p role="alert">{error}</p>}
    {notice && <p className="form-success" role="status">{notice}</p>}
    {!archived && <form className="project-form comment-form" onSubmit={post} aria-busy={pending === "post"}>
      <label>Add a comment<textarea ref={textarea} aria-describedby={hintId} value={body} onChange={event => setBody(event.target.value)} required maxLength={2000} rows={3} disabled={Boolean(pending)} /></label>
      <small id={hintId} className="form-hint">{body.length.toLocaleString()} / 2,000 characters. If posting fails, your text stays in this form.</small>
      <button className="primary-button" disabled={Boolean(pending) || !body.trim()}>{pending === "post" ? "Posting…" : "Post comment"}</button>
    </form>}
    {archived && <p>Comments are read-only in archived projects.</p>}
  </section>;
}

function CommentEntry({ comment, canDelete, confirming, pending, onOpen, onCancel, onDelete }: {
  comment: Comment; canDelete: boolean; confirming: boolean; pending: boolean;
  onOpen: () => void; onCancel: () => void; onDelete: () => Promise<void>;
}) {
  const trigger = useFormReturnFocus(confirming);
  return <li data-comment-id={comment.id}>
    <div className="comment-byline"><strong>{comment.author.name}</strong><time dateTime={comment.createdAt}>{formatTimestamp(comment.createdAt)}</time></div>
    <p className="comment-body">{comment.body}</p>
    {canDelete && (confirming
      ? <ActionConfirmation title="Delete this comment?" description="This permanently removes your comment from the conversation. This action cannot be undone." confirmLabel="Confirm comment deletion" pendingLabel="Deleting…" failureMessage="Could not delete comment." disabled={pending} onConfirm={onDelete} onCancel={onCancel} />
      : <button ref={trigger} type="button" className="project-secondary" disabled={pending} onClick={onOpen}>Delete comment</button>)}
  </li>;
}
