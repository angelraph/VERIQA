"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/// Small animations in plain CSS. Everything is visible from the first paint, even
/// before the page's code arrives, so a slow phone never looks at an empty screen.

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window);

/// Content further down the page fades in as it is scrolled to. What is already
/// on the screen is left alone.
function useReveal() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || calm() || el.getBoundingClientRect().top < window.innerHeight) return;
    el.dataset.reveal = "wait";
    const seen = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        el.dataset.reveal = "show";
        seen.disconnect();
      },
      { rootMargin: "0px 0px -60px 0px" }
    );
    seen.observe(el);
    return () => {
      seen.disconnect();
      delete el.dataset.reveal;
    };
  }, []);
  return ref;
}

export function Reveal({ children, delay = 0, className = "" }: { children: ReactNode; delay?: number; className?: string }) {
  return (
    <div ref={useReveal()} className={className} style={delay ? ({ "--reveal-delay": `${delay}s` } as CSSProperties) : undefined}>
      {children}
    </div>
  );
}

export function Stagger({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}

export function StaggerItem({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div ref={useReveal()} className={className}>
      {children}
    </div>
  );
}

/// Opens and closes by height. The text stays in the page for search engines.
export function Collapse({ open, children, className = "" }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <div className={`grid transition-[grid-template-rows,opacity,visibility] duration-[250ms] ${open ? "visible grid-rows-[1fr] opacity-100" : "invisible grid-rows-[0fr] opacity-0"} ${className}`}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

/// Counts up to a number when it scrolls into view, and again on live updates.
export function CountUp({ value, format = (n) => Math.round(n).toLocaleString("en-US"), className = "" }: { value: number; format?: (n: number) => string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el || shown.current === value) return;
    const land = () => {
      shown.current = value;
      setDisplay(value);
    };
    if (calm()) return land();
    let frame = 0;
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      seen.disconnect();
      const from = shown.current;
      const start = performance.now();
      const step = (now: number) => {
        const p = Math.min(1, Math.max(0, now - start) / 900);
        if (p === 1) return land();
        shown.current = from + (value - from) * (1 - (1 - p) ** 3);
        setDisplay(shown.current);
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    });
    seen.observe(el);
    return () => {
      seen.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [value]);

  return (
    <span ref={ref} className={`tabular-nums ${className}`}>
      {format(display)}
    </span>
  );
}
