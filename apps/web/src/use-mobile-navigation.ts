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
    if (!navigation.contains(document.activeElement)) navigation.querySelector<HTMLElement>(focusableSelector)?.focus();
    content.inert = true;
    document.body.style.overflow = "hidden";
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key !== "Tab") return;
      const controls = Array.from(navigation.querySelectorAll<HTMLElement>(focusableSelector))
        .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0);
      const target = event.shiftKey ? controls[controls.length - 1] : controls[0];
      const boundary = event.shiftKey ? controls[0] : controls[controls.length - 1];
      if (document.activeElement === boundary || !navigation.contains(document.activeElement)) {
        event.preventDefault();
        (target ?? navigation).focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      content.inert = previousInert;
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", keydown);
      const target = [opener, trigger.current, ...navigation.querySelectorAll<HTMLElement>(focusableSelector)]
        .find(element => element?.isConnected && element.getClientRects().length && getComputedStyle(element).visibility !== "hidden");
      target?.focus({ preventScroll: target === opener || target === trigger.current });
    };
  }, [open, mobile, close, sidebar, main, trigger]);
  return mobile;
}
