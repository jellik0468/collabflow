import { MailPlus, RefreshCw, Users } from "lucide-react";
import { apiFetch } from "./api";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import type { User } from "./auth";

class MemberRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await apiFetch(url, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new MemberRequestError(data?.error ?? "The request failed. Please try again.", response.status);
  return data;
}

export function WorkspaceMembers({ workspace }: { workspace: { id: string; name: string; role: "OWNER" | "MEMBER" } }) {
  const [members, setMembers] = useState<(User & { role: string })[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const emailInput = useRef<HTMLInputElement>(null);
  const invitationHintId = useId();
  useEffect(() => { if (!pending && notice === "Invitation sent.") emailInput.current?.focus(); }, [pending, notice]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api<{ members: (User & { role: string })[] }>(`/api/workspaces/${workspace.id}/members`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setMembers(data.members); setFailed(false); } })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof MemberRequestError && [401, 403, 404].includes(error.status)) setMembers(null);
        setFailed(true);
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [workspace.id, attempt]);
  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const email = String(new FormData(form).get("email"));
    setPending(true);
    setError("");
    setNotice("");
    try {
      await api(`/api/workspaces/${workspace.id}/invitations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }),
      });
      form.reset();
      setNotice("Invitation sent.");
    } catch (error) { setError(error instanceof Error ? error.message : "Could not send invitation."); }
    finally { setPending(false); }
  }
  return <div className="members-page">
    <div className="page-heading"><div><h1>Members</h1><p>People working together in <strong>{workspace.name}</strong>.</p></div></div>
    <div className="members-layout">
      <section className="panel members-roster" aria-labelledby="members-roster-heading">
        <div className="members-roster-heading"><div><h2 id="members-roster-heading">Workspace members</h2>
          <p>{members ? `${members.length} ${members.length === 1 ? "person" : "people"} in this workspace` : "Everyone with access to this workspace"}</p></div>
          <button type="button" className="project-secondary" aria-disabled={loading} onClick={() => { if (!loading) setAttempt(value => value + 1); }}>
            <RefreshCw size={15} aria-hidden="true" />{loading ? "Refreshing members…" : failed ? "Retry members" : "Refresh members"}
          </button>
        </div>
        {failed && <div className="members-load-error"><p role="alert">Could not load members.</p>
          <p>{members ? "Showing the roster from the last successful update." : "Check your connection and workspace access, then try again."}</p></div>}
        <p className="members-refresh-status" role="status">{loading ? "Loading members…" : !failed ? "Member list is up to date." : ""}</p>
        {members ? members.length ? <ul className="member-list">{members.map(member => <li key={member.id}>
          <span className="member-avatar" aria-hidden="true">{member.name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase()}</span>
          <span className="member-identity"><strong>{member.name}</strong><small>{member.email}</small></span>
          <span className={`member-role ${member.role === "OWNER" ? "member-role-owner" : ""}`}>{member.role === "OWNER" ? "Owner" : "Member"}</span>
        </li>)}</ul> : <div className="members-empty"><Users size={24} aria-hidden="true" /><h3>No members to show</h3><p>Refresh the roster to check for updates.</p></div>
          : !failed && <div className="members-loading" aria-hidden="true"><Users size={28} /></div>}
      </section>
      <section className="panel members-invitations" aria-labelledby="members-invitation-heading">
        <span className="members-invite-icon" aria-hidden="true"><MailPlus size={22} /></span>
        {workspace.role === "OWNER" ? <form className="project-form invitation-form" onSubmit={invite} aria-busy={pending}>
          <h2 id="members-invitation-heading">Invite a teammate</h2>
          <label>Email address<input ref={emailInput} aria-describedby={invitationHintId} autoComplete="email" spellCheck={false} type="email" name="email" required maxLength={254} disabled={pending} /></label>
          <p id={invitationHintId} className="form-hint">Invited teammates join as members. Invitations expire after seven days.</p>
          {error && <p role="alert">{error}</p>}
          {notice && <p className="form-success" role="status">{notice}</p>}
          <button className="primary-button" disabled={pending}>{pending ? "Sending…" : "Send invitation"}</button>
        </form> : <><h2 id="members-invitation-heading">Inviting teammates</h2><p>Workspace owners manage invitations. Ask an owner to invite someone to this workspace.</p></>}
      </section>
    </div>
  </div>;
}

export function AcceptInvitation({ user }: { user: User | null }) {
  const location = useLocation();
  const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [joined, setJoined] = useState<{ id: string; name: string } | null>(null);
  const next = encodeURIComponent("/invite" + location.hash);
  async function accept() {
    setPending(true);
    setError("");
    try {
      const data = await api<{ workspace: { id: string; name: string } }>("/api/invitations/accept", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      });
      if (user) localStorage.setItem(`collabflow-workspace:${user.id}`, data.workspace.id);
      setJoined(data.workspace);
      window.history.replaceState(null, "", "/invite");
    } catch (error) { setError(error instanceof Error ? error.message : "Could not accept invitation."); }
    finally { setPending(false); }
  }
  return <main className="auth-layout"><section className="auth-card">
    <h1>{joined ? "Workspace joined" : "Workspace invitation"}</h1>
    {joined ? <><p>You joined {joined.name}.</p><Link className="primary-button" to="/app">Open workspace</Link></>
      : !/^[A-Za-z0-9_-]{43}$/.test(token) ? <><p role="alert">This invitation link is incomplete.</p><Link to="/app">Open CollabFlow</Link></>
      : user ? <>
        <p>Signed in as {user.email}. Use the account matching the invitation email.</p>
        {error && <p role="alert">{error}</p>}
        <button className="primary-button" disabled={pending} onClick={accept}>{pending ? "Joining…" : "Accept invitation"}</button>
      </> : <>
        <p>Sign in or create an account with the email address that received this invitation.</p>
        <div className="project-actions"><Link className="primary-button" to={`/login?next=${next}`}>Sign in</Link>
          <Link className="project-back" to={`/register?next=${next}`}>Create an account</Link></div>
      </>}
  </section></main>;
}
