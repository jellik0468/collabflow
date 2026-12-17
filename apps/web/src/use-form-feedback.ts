import { focusFeedback } from "./focus-feedback";
import { useEffect, useId, useRef, useState } from "react";

/** Keep save feedback connected to its form without interrupting work elsewhere. */
export function useFormFeedback() {
  const form = useRef<HTMLFormElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const saving = useRef(false);
  const errorId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [focusError, setFocusError] = useState(false);

  useEffect(() => { name.current?.focus(); }, []);
  useEffect(() => {
    if (!focusError) return;
    if (document.activeElement === document.body || form.current?.contains(document.activeElement)) {
      if (invalid) name.current?.focus();
      else feedback.current?.focus();
    }
    setFocusError(false);
  }, [error, invalid, focusError]);

  function clearError() { setError(""); setInvalid(false); }
  function fail(message: string, invalidName = false) {
    setError(message);
    setInvalid(invalidName);
    setFocusError(true);
  }
  function begin() {
    if (saving.current) return false;
    saving.current = true;
    clearError();
    setPending(true);
    return true;
  }
  function finish() { saving.current = false; setPending(false); }
  return { form, name, feedback, errorId, pending, error, invalid, clearError, fail, begin, finish };
}

/** Restore an inline editor or confirmation trigger only when closing it left focus on the page. */
export function useFormReturnFocus(open: boolean) {
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && document.activeElement === document.body && trigger.current?.getClientRects().length) {
      focusFeedback(trigger.current);
    }
    wasOpen.current = open;
  }, [open]);
  return trigger;
}
