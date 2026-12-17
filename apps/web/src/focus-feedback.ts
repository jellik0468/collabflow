export function focusFeedback(target: HTMLElement | null) {
  if (!target) return;
  const panel = target.closest("dialog");
  target.focus({ preventScroll: Boolean(panel) });
  if (!panel) return;
  const header = panel.querySelector(".task-dialog-header");
  const top = (header?.getBoundingClientRect().bottom ?? panel.getBoundingClientRect().top) + 12;
  const bounds = (target.closest("label") ?? target).getBoundingClientRect();
  // Keep feedback clear of the sticky header, even after submitting a long form.
  if (bounds.top < top || bounds.bottom > panel.getBoundingClientRect().bottom - 12) {
    panel.scrollTop += bounds.top - top;
  }
}

