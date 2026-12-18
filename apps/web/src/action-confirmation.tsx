import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { focusFeedback } from "./focus-feedback";

export function ActionConfirmation({ title, description, confirmLabel, pendingLabel, failureMessage, onConfirm, onCancel, disabled = false }: {
  title: string; description: string; confirmLabel: string; pendingLabel: string; failureMessage: string;
  onConfirm: () => Promise<void>; onCancel: () => void; disabled?: boolean;
}) {
  const headingId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const section = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { focusFeedback(cancel.current); }, []);
  useEffect(() => {
    if (error && !pending && (document.activeElement === document.body || section.current?.contains(document.activeElement))) {
      focusFeedback(feedback.current);
    }
  }, [error, pending]);

  async function confirm() {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try { await onConfirm(); }
    catch (error) { setError(error instanceof Error ? error.message : failureMessage); }
    finally { inFlight.current = false; setPending(false); }
  }

  return <section ref={section} className="action-confirm" aria-labelledby={headingId} aria-describedby={`${descriptionId}${error ? ` ${errorId}` : ""}`} aria-busy={pending || disabled}>
    <div className="action-confirm-heading"><AlertTriangle size={18} aria-hidden="true" /><h3 id={headingId}>{title}</h3></div>
    <p id={descriptionId}>{description}</p>
    {error && <p ref={feedback} id={errorId} className="save-form-error" role="alert" tabIndex={-1}>{error}</p>}
    <div className="project-actions">
      <button ref={cancel} type="button" className="project-secondary" disabled={pending || disabled} onClick={onCancel}>Cancel</button>
      <button type="button" className="action-confirm-button" aria-disabled={pending || disabled} onClick={confirm}>{pending ? pendingLabel : confirmLabel}</button>
    </div>
  </section>;
}
