import { useEffect, useState, type RefObject } from "react";

const mobileQuery = "(max-width: 760px)";
const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useMobileNavigation(open: boolean, close: () => void, sidebar: RefObject<HTMLElement>, main: RefObject<HTMLElement>, trigger: RefObject<HTMLButtonElement>) {
  const [mobile, setMobile] = useState(() => window.matchMedia(mobileQuery).matches);
  useEffect(() => {
    const media = window.matchMedia(mobileQuery);
    const change = () => {
      setMobile(media.matches);
      if (!media.matches) close();
    };
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, [close]);

  useEffect(() => {
    const navigation = sidebar.current;
    const content = main.current;
    if (!open || !mobile || !navigation || !content) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    const previousInert = content.inert;
    if (!navigation.contains(document.activeElement)) navigation.querySelector<HTMLElement>(focusableSelector)?.focus({ preventScroll: true });
    content.inert = true;
    document.body.style.overflow = "hidden";
    let revealFrame: number | undefined;
    const revealFocusedControl = () => {
      if (revealFrame !== undefined) cancelAnimationFrame(revealFrame);
      revealFrame = requestAnimationFrame(() => {
        revealFrame = undefined;
        const target = document.activeElement;
        if (!(target instanceof HTMLElement) || target === navigation || !navigation.contains(target)) return;
        const bounds = target.getBoundingClientRect();
        const menu = navigation.getBoundingClientRect();
        const top = Math.max(0, menu.top) + 8;
        const bottom = Math.min(window.innerHeight, menu.bottom) - 8;
        // A viewport resize can finish after native focus scrolling. Reveal the
        // control using the current layout, without scrolling the locked page.
        if (bounds.bottom > bottom) navigation.scrollTop += bounds.bottom - bottom;
        else if (bounds.top < top) navigation.scrollTop += bounds.top - top;
      });
    };
    const observer = new ResizeObserver(revealFocusedControl);
    observer.observe(navigation);
    navigation.addEventListener("focusin", revealFocusedControl);
    window.addEventListener("resize", revealFocusedControl);
    revealFocusedControl();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key !== "Tab") return;
      const controls = Array.from(navigation.querySelectorAll<HTMLElement>(focusableSelector))
        .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0);
      const target = event.shiftKey ? controls[controls.length - 1] : controls[0];
      const boundary = event.shiftKey ? controls[0] : controls[controls.length - 1];
      if (document.activeElement === boundary || !navigation.contains(document.activeElement)) {
        event.preventDefault();
        (target ?? navigation).focus({ preventScroll: true });
        revealFocusedControl();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      observer.disconnect();
      navigation.removeEventListener("focusin", revealFocusedControl);
      window.removeEventListener("resize", revealFocusedControl);
      if (revealFrame !== undefined) cancelAnimationFrame(revealFrame);
      content.inert = previousInert;
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", keydown);
      // When resizing hides the mobile trigger, return to the primary workspace
      // picker rather than a utility button that may precede it in the header.
      const workspacePicker = navigation.querySelector<HTMLElement>("#workspace-switcher:not(:disabled)");
      const target = [opener, trigger.current, workspacePicker, ...navigation.querySelectorAll<HTMLElement>(focusableSelector)]
        .find(element => element?.isConnected && element.getClientRects().length && getComputedStyle(element).visibility !== "hidden");
      target?.focus({ preventScroll: target === opener || target === trigger.current });
    };
  }, [open, mobile, close, sidebar, main, trigger]);
  return mobile;
}
