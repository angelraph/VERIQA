"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

/// A new page opens at its top. Next skips this when the page is still loading
/// as it opens, which left people at the bottom of the next page. Going back
/// keeps the place the browser remembers, and links to a section still work.
export function useScrollTop() {
  const path = usePathname();
  const last = useRef(path);
  const wentBackTo = useRef<string | null>(null);

  useEffect(() => {
    const back = () => {
      wentBackTo.current = window.location.pathname;
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  useEffect(() => {
    if (last.current === path) return;
    last.current = path;
    const wentBack = wentBackTo.current === path;
    wentBackTo.current = null;
    if (!wentBack && !window.location.hash) window.scrollTo({ top: 0, behavior: "instant" });
  }, [path]);
}