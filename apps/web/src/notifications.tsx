import { formatTimestamp } from "./date-format";
import { apiFetch } from "./api";
import { focusFeedback } from "./focus-feedback";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Bell, Check, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";

type Notice = { id: string; message: string; href: string | null; readAt: string | null; createdAt: string };
type Inbox = { unread: number; total: number; nextCursor: string | null; notifications: Notice[] };

export function useNotifications() {
  const [data, setData] = useState<Inbox | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const loadingRequest = useRef(true);
  const request = useRef<AbortController | null>(null);
  const loadedPages = useRef(1);
  const writing = useRef(new Set<string>());
  const refresh = useCallback(() => {
    if (loadingRequest.current) return false;
    loadingRequest.current = true;
    setLoading(true);
    setAttempt(value => value + 1);
    return true;
  }, []);
  useEffect(() => {
    const visibleRefresh = () => { if (document.visibilityState === "visible") refresh(); };
    const interval = window.setInterval(visibleRefresh, 30_000);
    window.addEventListener("focus", visibleRefresh);
    document.addEventListener("visibilitychange", visibleRefresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", visibleRefresh);
      document.removeEventListener("visibilitychange", visibleRefresh);
    };
  }, [refresh]);
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    loadingRequest.current = true;
    setLoading(true);
    async function fetchPage(cursor?: string): Promise<Inbox> {
      const response = await apiFetch(`/api/notifications${cursor ? `?before=${encodeURIComponent(cursor)}` : ""}`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("Could not load notifications.");
      return response.json();
    }
    async function load() {
      let inbox = await fetchPage();
      let fetchedPages = 1;
      for (let page = 1; page < pages && inbox.nextCursor; page++) {
        const older = await fetchPage(inbox.nextCursor);
        inbox = { ...inbox, nextCursor: older.nextCursor, notifications: [...inbox.notifications, ...older.notifications] };
        fetchedPages++;
      }
      if (!controller.signal.aborted) { loadedPages.current = fetchedPages; setData(inbox); setFailed(false); }
    }
    load().catch(() => { if (!controller.signal.aborted) { setFailed(true); } })
      .finally(() => { if (!controller.signal.aborted) { loadingRequest.current = false; setLoading(false); } });
    return () => controller.abort();
  }, [attempt, pages]);

  async function markRead(id: string) {
    if (writing.current.has(id)) return;
    writing.current.add(id);
    setPending(current => new Set(current).add(id));
    setErrors(current => { const next = { ...current }; delete next[id]; return next; });
    try {
      const response = await apiFetch(`/api/notifications/${id}/read`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      if (!response.ok) throw new Error("Could not mark the notification as read.");
      // The acknowledged write must not be overwritten by an older inbox read.
      request.current?.abort();
      setData(current => {
        if (!current) return current;
        const wasUnread = current.notifications.some(notice => notice.id === id && !notice.readAt);
        return {
          ...current, unread: Math.max(0, current.unread - Number(wasUnread)),
          notifications: current.notifications.map(notice => notice.id === id ? { ...notice, readAt: notice.readAt ?? new Date().toISOString() } : notice),
        };
      });
      loadingRequest.current = true;
      setLoading(true);
      setAttempt(value => value + 1);
    } catch (error) { setErrors(current => ({ ...current, [id]: error instanceof Error ? error.message : "Could not save." })); }
    finally {
      writing.current.delete(id);
      setPending(current => { const next = new Set(current); next.delete(id); return next; });
    }
  }
  function loadOlder() {
    if (loadingRequest.current || !data?.nextCursor) return false;
    loadingRequest.current = true;
    setLoading(true);
    setPages(loadedPages.current + 1);
    setAttempt(value => value + 1);
    return true;
  }
  return { data, failed, loading, pending, errors, refresh, markRead, loadOlder, olderRequested: (loading || failed) && pages > loadedPages.current };
}

export function NotificationBell({ inbox }: { inbox: ReturnType<typeof useNotifications> }) {
  const unread = inbox.data?.unread;
  return <Link to="/app/notifications" className="icon-button notification-bell" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}>
    <Bell size={19} />
    {Boolean(unread) && <span aria-hidden="true">{unread! > 99 ? "99+" : unread}</span>}
  </Link>;
}

export function NotificationInbox({ inbox }: { inbox: ReturnType<typeof useNotifications> }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const loadError = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const errorId = useId();
  const loadFocus = useRef<{ control: HTMLButtonElement; older: boolean; ids: Set<string> } | null>(null);
  const readFocus = useRef<{ control: HTMLButtonElement; id: string } | null>(null);
  useEffect(() => {
    const focus = loadFocus.current;
    if (inbox.loading || !focus) return;
    loadFocus.current = null;
    if (document.activeElement !== document.body && document.activeElement !== focus.control) return;
    const target = focus.older ? Array.from(list.current?.querySelectorAll<HTMLElement>("[data-notification-id]") ?? [])
      .find(row => !focus.ids.has(row.dataset.notificationId!)) : null;
    focusFeedback(inbox.failed ? loadError.current : target ?? heading.current);
  }, [inbox.loading, inbox.data, inbox.failed]);
  useEffect(() => {
    const focus = readFocus.current;
    if (!focus || inbox.pending.has(focus.id)) return;
    const row = Array.from(list.current?.querySelectorAll<HTMLElement>("[data-notification-id]") ?? [])
      .find(row => row.dataset.notificationId === focus.id);
    const target = row?.querySelector<HTMLElement>('[role="alert"], [data-notification-read]');
    if (!target && row) return;
    readFocus.current = null;
    if (document.activeElement === document.body || document.activeElement === focus.control) focusFeedback(target ?? heading.current);
  }, [inbox.pending, inbox.data, inbox.errors]);
  function load(control: HTMLButtonElement, older = false) {
    const started = older ? inbox.loadOlder() : inbox.refresh();
    if (started) loadFocus.current = { control, older: older || inbox.olderRequested, ids: new Set(inbox.data?.notifications.map(notice => notice.id)) };
  }
  return <section className="panel workspace-empty notification-inbox" aria-labelledby="notifications-title">
    <div className="project-page-heading"><h1 ref={heading} id="notifications-title" tabIndex={-1}>Notifications</h1>
      <button className="project-secondary" aria-disabled={inbox.loading} aria-describedby={inbox.failed ? errorId : undefined}
        onClick={event => load(event.currentTarget)}><RefreshCw size={16} aria-hidden="true" />{inbox.loading && inbox.data ? "Refreshing…" : "Refresh notifications"}</button></div>
    {inbox.failed && <div className="notification-feedback">
      <p ref={loadError} id={errorId} role="alert" tabIndex={-1}>Could not load notifications.</p>
      {inbox.data && <p>Showing notifications from the last successful update.</p>}
      <button className="primary-button" aria-disabled={inbox.loading} aria-describedby={errorId} onClick={event => load(event.currentTarget)}>{inbox.loading ? "Retrying notifications…" : "Try again"}</button>
    </div>}
    {inbox.loading && <p role="status">{inbox.data ? "Refreshing notifications…" : "Loading notifications…"}</p>}
    {inbox.data && <>
        <p role="status">{inbox.data.unread} unread</p>
        {inbox.data.notifications.length ? <ol ref={list} className="notification-list" aria-busy={inbox.loading}>{inbox.data.notifications.map(notice => <li key={notice.id} data-notification-id={notice.id} data-unread={!notice.readAt} tabIndex={-1}>
          <p>{notice.href ? <Link className="project-back" to={notice.href}>{notice.message}</Link> : notice.message}</p>
          <div className="notification-meta"><time dateTime={notice.createdAt}>{formatTimestamp(notice.createdAt)}</time>
          {!notice.readAt ? <button className="project-secondary" aria-disabled={inbox.pending.has(notice.id)} aria-describedby={inbox.errors[notice.id] ? `${errorId}-${notice.id}` : undefined}
            onClick={event => { readFocus.current = { control: event.currentTarget, id: notice.id }; void inbox.markRead(notice.id); }}>{inbox.pending.has(notice.id) ? "Marking as read…" : "Mark as read"}</button>
            : <span className="notification-read" data-notification-read tabIndex={-1}><Check size={14} aria-hidden="true" />Read</span>}
          </div>
          {!notice.readAt && inbox.errors[notice.id] && <p id={`${errorId}-${notice.id}`} role="alert" tabIndex={-1}>{inbox.errors[notice.id]}</p>}
        </li>)}</ol> : <div className="notification-empty">
          <div className="dashboard-state-icon" aria-hidden="true"><Bell size={24} /></div>
          <h2>You're all caught up</h2><p>No notifications yet.</p>
          <p>Task assignments and workspace invitations will appear here.</p>
        </div>}
        {inbox.data.nextCursor && <button className="project-secondary" aria-disabled={inbox.loading} aria-describedby={inbox.failed ? errorId : undefined}
          onClick={event => load(event.currentTarget, true)}>{inbox.loading && inbox.olderRequested ? "Loading older notifications…" : "Load older notifications"}</button>}
      </>}
  </section>;
}
