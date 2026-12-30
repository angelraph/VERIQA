"use client";

import { useCallback, useSyncExternalStore } from "react";

/// Names a shop gives its customers ("Mama Ngozi"), like contact names in a
/// phonebook. They never go on-chain: there a customer is only an anonymous ID.
/// Veriga keeps a copy it can't read, see lib/safe.ts.
const PREFIX = "veriga.customerNames.v1:";
const TIMES = "veriga.customerNamesAt.v1:";
const EVENT = "veriga-customer-names";
export const NAMES_EVENT = EVENT;

/// customer => [name, when it was written]. An empty name was deleted.
export type PackedNames = Record<string, [string, number]>;

type Names = Record<string, string>;
const cache = new Map<string, { raw: string | null; names: Names }>();
const EMPTY: Names = {};

function read(shop: string): Names {
  if (typeof window === "undefined" || !shop) return EMPTY;
  const key = PREFIX + shop.toLowerCase();
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    return EMPTY;
  }
  const hit = cache.get(key);
  if (hit && hit.raw === raw) return hit.names;
  let names: Names = EMPTY;
  try {
    names = raw ? (JSON.parse(raw) as Names) : EMPTY;
  } catch {
    names = EMPTY;
  }
  cache.set(key, { raw, names });
  return names;
}

function readTimes(shop: string): Record<string, number> {
  try {
    return JSON.parse(window.localStorage.getItem(TIMES + shop.toLowerCase()) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

function write(shop: string, names: Names, times: Record<string, number>) {
  try {
    window.localStorage.setItem(PREFIX + shop.toLowerCase(), JSON.stringify(names));
    window.localStorage.setItem(TIMES + shop.toLowerCase(), JSON.stringify(times));
  } catch {
    // Private browsing: the name lasts for this session only.
  }
  window.dispatchEvent(new Event(EVENT));
}

/// Everything on this phone, and whether any of it is newer than `than`.
export function packNames(shop: string, than: PackedNames): { names: PackedNames; newer: boolean } {
  const names = read(shop);
  const times = readTimes(shop);
  const out: PackedNames = {};
  for (const c of new Set([...Object.keys(names), ...Object.keys(times)])) out[c] = [names[c] ?? "", times[c] ?? 1];
  return { names: out, newer: Object.entries(out).some(([c, [, at]]) => at > (than[c]?.[1] ?? 0)) };
}

/// Takes in names from the owner's other phone. The newest version wins.
export function mergeNames(shop: string, from: PackedNames) {
  const names = { ...read(shop) };
  const times = readTimes(shop);
  let changed = false;
  for (const [c, [name, at]] of Object.entries(from)) {
    if (at <= (times[c] ?? (c in names ? 1 : 0))) continue;
    if (name) names[c] = name;
    else delete names[c];
    times[c] = at;
    changed = true;
  }
  if (changed) write(shop, names, times);
}

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(EVENT, cb);
  };
}

export function useCustomerNames(shop: string | undefined) {
  const names = useSyncExternalStore(subscribe, () => read(shop ?? ""), () => EMPTY);

  const setName = useCallback(
    (customer: string, name: string) => {
      if (!shop) return;
      const next = { ...read(shop) };
      const clean = name.trim().slice(0, 40);
      if (clean) next[customer.toLowerCase()] = clean;
      else delete next[customer.toLowerCase()];
      write(shop, next, { ...readTimes(shop), [customer.toLowerCase()]: Date.now() });
    },
    [shop]
  );

  const nameOf = useCallback((customer: string) => names[customer.toLowerCase()] ?? null, [names]);
  return { names, nameOf, setName };
}
