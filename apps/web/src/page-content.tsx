import { useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

export function PageContent({ label, children }: { label: string; children: ReactNode }) {
  const { pathname } = useLocation();
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previousTitle = document.title;
    return () => { document.title = previousTitle; };
  }, []);
  useEffect(() => { document.title = `${label} · CollabFlow`; }, [label]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.search);
      // Requested panels manage their own focus once their data has loaded.
      if (params.has("task") || params.get("newTask") === "1") return;
      if (document.querySelector('dialog[open], [aria-modal="true"]') || content.current?.closest("[inert]")) return;
      content.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [pathname]);
  return <div ref={content} id="page-content" className="page" role="region" aria-label={`${label} content`} tabIndex={-1}>{children}</div>;
}
