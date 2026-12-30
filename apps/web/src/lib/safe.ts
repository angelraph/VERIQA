"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { API_BASE } from "./config";
import { postAction, signAction, type ActionSigner } from "./appActions";
import { mergeNames, NAMES_EVENT, packNames, type PackedNames } from "./customerNames";
import { csvFile, saveFile } from "./debtText";
import { exportDeviceKey } from "./deviceKey";

/// The copies Veriga keeps for a shop. They are encrypted on this phone first,
/// so the server holds them without being able to read them.
interface Safe {
  backupAt: string | null;
  names: string | null;
  namesAt: string | null;
}
type Owner = ActionSigner & { mode: "wallet" | "device" | null };

export function useSafe(s: Owner, enabled = true) {
  return useQuery({
    queryKey: ["safe", s.address],
    queryFn: () => postAction<Safe>("/growth/safe/list", s, "safe.list", {}),
    enabled: Boolean(enabled && s.address && s.mode === "device"),
    staleTime: 5 * 60_000,
    retry: 1,
  });
}

export const saveWithVeriga = (s: ActionSigner, backup: string, lock: string) => postAction<{ backupAt: string }>("/growth/safe/save", s, "safe.save", { backup, lock });
export const removeFromVeriga = (s: ActionSigner) => postAction("/growth/safe/remove", s, "safe.remove", {});

/// Asks for a shop's sealed key from a new phone. Only the right passcode gets it.
export async function openFromVeriga(shop: string, lock: string): Promise<string> {
  const res = await fetch(`${API_BASE}/growth/safe/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ shop, lock }) }).catch(() => null);
  if (!res || res.status >= 500) throw new Error("rs.offline");
  if (res.status === 429) throw new Error("rs.tooMany");
  if (!res.ok) throw new Error("rs.noMatch");
  return ((await res.json()) as { backup: string }).backup;
}

// Customer names

const enc = new TextEncoder();
const b64u = (b: Uint8Array) => {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64u = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function namesKey(): Promise<CryptoKey | null> {
  const k = exportDeviceKey();
  if (!k) return null;
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(`veriga-names-v1:${k.toLowerCase()}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function openNames(key: CryptoKey, data: string): Promise<PackedNames> {
  const [, iv, ct] = data.split(".");
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, key, unb64u(ct))));
}

async function saveNames(s: ActionSigner, key: CryptoKey, names: PackedNames): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = `vn1.${b64u(iv)}.${b64u(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(names)))))}`;
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(data))), (x) => x.toString(16).padStart(2, "0")).join("");
  const res = await fetch(`${API_BASE}/growth/safe/names`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...(await signAction(s, "safe.names", { hash })), data }) });
  if (!res.ok) throw new Error(`names not saved (${res.status})`);
  return data;
}

/// Keeps customer names the same on all of the owner's phones, and brings them
/// back after a restore. The newest version of each name wins.
export function useNamesBackup(s: Owner, enabled: boolean) {
  const client = useQueryClient();
  const on = enabled && s.mode === "device";
  const safe = useSafe(s, on);
  const arrived = safe.dataUpdatedAt;
  useEffect(() => {
    if (!on || !s.address || !arrived) return;
    const shop = s.address;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    let stopped = false;
    async function sync() {
      if (running || stopped) return;
      running = true;
      try {
        const key = await namesKey();
        if (!key) return;
        // Ask again before writing, so another phone's new names aren't lost.
        let there = client.getQueryData<Safe>(["safe", shop]) ?? null;
        if (there?.names) mergeNames(shop, await openNames(key, there.names));
        if (!packNames(shop, there?.names ? await openNames(key, there.names) : {}).newer) return;
        there = await postAction<Safe>("/growth/safe/list", s, "safe.list", {});
        const remote = there.names ? await openNames(key, there.names) : {};
        mergeNames(shop, remote);
        const mine = packNames(shop, remote);
        if (mine.newer) there = { ...there, names: await saveNames(s, key, mine.names), namesAt: new Date().toISOString() };
        client.setQueryData(["safe", shop], there);
      } catch {
        // Offline: the names are still on this phone, and the next visit tries again.
      } finally {
        running = false;
      }
    }
    const soon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void sync(), 1_500);
    };
    void sync();
    window.addEventListener(NAMES_EVENT, soon);
    window.addEventListener("online", soon);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener(NAMES_EVENT, soon);
      window.removeEventListener("online", soon);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, s.address, Boolean(arrived)]);
}

// The whole history, as the owner's own file

interface HistoryRow {
  at: string;
  amountUSD: number;
  local: { currency: string; amount: number } | null;
  seller: string | null;
  customer: string | null;
  status: "crypto" | "confirmed" | "saved" | "removed";
  receipt: string | null;
  txHash: string | null;
  ref: string;
  record: string | null;
}
const STATUS = { crypto: "Paid in crypto", confirmed: "Customer confirmed", saved: "Saved by the shop", removed: "Removed" };

const stamp = (iso: string) => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/// Downloads every sale from the first day. It stops with an error instead of
/// saving a file with a page missing.
export async function downloadHistory(s: ActionSigner, names: Record<string, string>, step: (n: number) => void): Promise<number> {
  const all: HistoryRow[] = [];
  const seen = new Set<string>();
  for (const kind of ["confirmed", "saved"]) {
    for (let page = 0; ; page++) {
      const r = await postAction<{ rows: HistoryRow[]; more: boolean }>("/growth/safe/history", s, "history.list", { kind, page });
      for (const row of r.rows) {
        const id = `${row.ref}:${row.receipt ?? ""}`;
        if (!seen.has(id)) all.push(row);
        seen.add(id);
      }
      step(all.length);
      if (!r.more) break;
    }
  }
  all.sort((a, b) => a.at.localeCompare(b.at));
  const lines = all.map((r) => [
    stamp(r.at),
    r.local?.currency ?? "USD",
    r.local?.amount ?? r.amountUSD,
    Number(r.amountUSD.toFixed(2)),
    r.seller ?? "",
    (r.customer && names[r.customer.toLowerCase()]) || r.customer || "",
    STATUS[r.status],
    r.receipt ?? "",
    r.txHash ?? "Going on QIE",
    r.ref,
    r.record ?? "",
  ]);
  const head = ["Date", "Currency", "Amount", "In US dollars", "Sold by", "Customer", "Status", "Receipt", "QIE transaction", "Sale code on QIE", "Signed record (proof for a sale saved without scanning)"];
  saveFile(`veriga-full-history-${stamp(new Date().toISOString()).slice(0, 10)}.csv`, csvFile([head, ...lines]));
  return all.length;
}
