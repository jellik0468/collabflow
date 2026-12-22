import { advanceSessionRevision } from "./api";
import { focusFeedback } from "./focus-feedback";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Command, LogOut } from "lucide-react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";

export type User = { id: string; name: string; email: string };

class AuthError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

async function authRequest(path: string, input?: object, signal?: AbortSignal): Promise<User | null> {
  const response = await fetch(`/api/auth/${path}`, {
    cache: "no-store", signal,
    ...(input && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new AuthError(data?.error ?? "The server is unavailable. Try again.", response.status);
  if (!data?.user) throw new Error("The server returned an incomplete response. Try again.");
  return data.user;
}

function announceSessionChange() {
  localStorage.setItem("collabflow-session-change", `${Date.now()}-${Math.random()}`);
}

export function useSession() {
  const [session, setSessionState] = useState<User | null | undefined>(undefined);
  const currentSession = useRef<User | null | undefined>(undefined);
  const request = useRef<AbortController>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const setSession = useCallback((user: User | null) => {
    request.current?.abort();
    currentSession.current = user;
    advanceSessionRevision();
    setFailed(false);
    setSessionState(user);
  }, []);
  useEffect(() => {
    let active = true;
    function check() {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      authRequest("me", undefined, controller.signal).then(user => {
        if (active && !controller.signal.aborted) setSession(user);
      }).catch(error => {
        if (!active || controller.signal.aborted) return;
        if (error instanceof AuthError && error.status === 401) setSession(null);
        else if (currentSession.current === undefined) setFailed(true);
      });
    }
    const recheckVisible = () => {
      if (currentSession.current && document.visibilityState === "visible") check();
    };
    const changed = (event: StorageEvent) => { if (event.key === "collabflow-session-change") check(); };
    const expired = () => setSession(null);
    window.addEventListener("collabflow-session-expired", expired);
    window.addEventListener("storage", changed);
    window.addEventListener("focus", recheckVisible);
    document.addEventListener("visibilitychange", recheckVisible);
    const interval = window.setInterval(recheckVisible, 60_000);
    check();
    return () => {
      active = false;
      request.current?.abort();
      clearInterval(interval);
      window.removeEventListener("collabflow-session-expired", expired);
      window.removeEventListener("storage", changed);
      window.removeEventListener("focus", recheckVisible);
      document.removeEventListener("visibilitychange", recheckVisible);
    };
  }, [attempt, setSession]);
  return { session, setSession, failed, retry: () => { setFailed(false); setAttempt(value => value + 1); } };
}

export function RequireSession({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const next = encodeURIComponent(location.pathname + location.search + location.hash);
  return children ?? <Navigate to={`/login?next=${next}`} replace />;
}

export function AuthPage({ mode, user, onUser }: {
  mode: "login" | "register"; user: User | null; onUser: (user: User) => void;
}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const errorSummary = useRef<HTMLParagraphElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const submission = useRef<AbortController | null>(null);
  useEffect(() => () => { submission.current?.abort(); submission.current = null; }, []);
  const [invalidField, setInvalidField] = useState<"name" | "password" | null>(null);
  const errorId = useId();
  const passwordHintId = useId();
  const passwordLabelId = useId();
  useEffect(() => {
    if (!pending && error && (document.activeElement === document.body || form.current?.contains(document.activeElement))) {
      focusFeedback(invalidField === "name" ? nameInput.current : invalidField === "password" ? passwordInput.current : errorSummary.current);
    }
  }, [pending, error, invalidField]);
  function clearError() { setError(""); setInvalidField(null); }
  const register = mode === "register";
  const next = params.get("next") ?? "";
  const destination = /^\/(?:app(?:[/?#]|$)|invite(?:#|$))/.test(next) && !next.includes("\\") ? next : "/app";
  if (user) return <Navigate to={destination} replace />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    clearError();
    const data = new FormData(event.currentTarget);
    if (register && !String(data.get("name")).trim()) {
      setInvalidField("name");
      setError("Enter your full name.");
      return;
    }
    const password = String(data.get("password"));
    if (register && new TextEncoder().encode(password).length > 72) {
      setInvalidField("password");
      setError("Use a shorter password. The limit is 72 bytes.");
      return;
    }
    submitting.current = true;
    const controller = new AbortController();
    submission.current = controller;
    setPending(true);
    try {
      const result = await authRequest(mode, Object.fromEntries(data), controller.signal);
      if (controller.signal.aborted) return;
      if (!result) throw new Error("Your session could not be started. Try again.");
      onUser(result);
      announceSessionChange();
      navigate(destination, { replace: true });
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof AuthError ? error.message : "Could not connect. Try again.");
    } finally {
      submitting.current = false;
      if (submission.current === controller) submission.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <main className="auth-layout">
    <section className="auth-card" aria-labelledby="auth-title">
      <div className="brand"><div className="brand-mark"><Command size={19} /></div><span>collab<span className="brand-accent">flow</span></span></div>
      <h1 id="auth-title">{register ? "Create your account" : "Sign in to CollabFlow"}</h1>
      <form ref={form} className="auth-form" onSubmit={submit} onChange={clearError} aria-busy={pending} aria-describedby={error ? errorId : undefined}>
        {error && <p ref={errorSummary} id={errorId} className="auth-error" role="alert" tabIndex={-1}>{error}</p>}
        {register && <label>Full name<input ref={nameInput} name="name" autoComplete="name" maxLength={80} required disabled={pending}
          aria-invalid={invalidField === "name" || undefined} aria-describedby={invalidField === "name" ? errorId : undefined} /></label>}
        <label>Email address<input name="email" type="email" autoComplete="email" maxLength={254} required disabled={pending} /></label>
        <label><span id={passwordLabelId}>Password</span><input aria-labelledby={passwordLabelId} ref={passwordInput} name="password" type="password" autoComplete={register ? "new-password" : "current-password"} minLength={register ? 10 : undefined} maxLength={128} required disabled={pending}
          aria-invalid={invalidField === "password" || undefined} aria-describedby={register ? `${passwordHintId}${invalidField === "password" ? ` ${errorId}` : ""}` : undefined} />
          {register && <small id={passwordHintId}>Use at least 10 characters.</small>}
        </label>
        <button className="primary-button" aria-disabled={pending}>{pending ? "Please wait…" : register ? "Create account" : "Sign in"}</button>
      </form>
      <p className="auth-switch">{register ? "Have an account? " : "New to CollabFlow? "}
        <Link to={`/${register ? "login" : "register"}${next ? `?next=${encodeURIComponent(next)}` : ""}`}>{register ? "Sign in" : "Create an account"}</Link>
      </p>
    </section>
  </main>;
}

export function SignOut({ onSignOut }: { onSignOut: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function signOut() {
    setPending(true);
    setError(false);
    try {
      await authRequest("logout", {});
      onSignOut();
      announceSessionChange();
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return <div>
    <button className="icon-button" aria-label="Sign out" title="Sign out" disabled={pending} onClick={signOut}><LogOut size={18} /></button>
    {error && <small role="alert">Sign-out failed. Try again.</small>}
  </div>;
}
