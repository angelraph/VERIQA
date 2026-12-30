"use client";

import { useEffect } from "react";
import { API_BASE } from "./config";

/// Tells Veriga when a page breaks, so it can be fixed without waiting for
/// someone to complain. Sends the error text and the page only. The server
/// strips anything private before saving it.
const QUEUE = "veriga.errors";
const MAX_PER_VISIT = 5;
const seen = new Set<string>();

// Choices, browser noise and a wallet add-on that is off. Not Veriga's faults.
const IGNORE = /user rejected|user denied|ResizeObserver loop|AbortError|^Script error\.?$|Failed to connect to MetaMask/i;

type Report = { message: string; path: string };

async function send(r: Report): Promise<boolean> {
  try {
    return (await fetch(`${API_BASE}/log/error`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(r), keepalive: true })).ok;
  } catch {
    return false;
  }
}

function waiting(): Report[] {
  try {
    const q = JSON.parse(localStorage.getItem(QUEUE) ?? "[]");
    return Array.isArray(q) ? q : [];
  } catch {
    return [];
  }
}

export async function reportError(err: unknown): Promise<void> {
  const e = err as { name?: string; message?: string } | undefined;
  const message = `${e?.name ? `${e.name}: ` : ""}${e?.message ?? String(err)}`.slice(0, 1000);
  if (IGNORE.test(message) || seen.has(message) || seen.size >= MAX_PER_VISIT) return;
  seen.add(message);
  // pathname only: links carry ids and sale details after "#".
  const report = { message, path: window.location.pathname };
  if (await send(report)) return;
  // No connection. Keep it and send it next time the app opens.
  try {
    localStorage.setItem(QUEUE, JSON.stringify([...waiting(), report].slice(-MAX_PER_VISIT)));
  } catch {
    /* storage full or blocked */
  }
}

export function useErrorReports() {
  useEffect(() => {
    const onError = (e: ErrorEvent) => void reportError(e.error ?? e.message);
    const onRejection = (e: PromiseRejectionEvent) => void reportError(e.reason);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    (async () => {
      const queued = waiting();
      if (!queued.length) return;
      localStorage.removeItem(QUEUE);
      for (const r of queued) await send(r);
    })().catch(() => undefined);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
}
