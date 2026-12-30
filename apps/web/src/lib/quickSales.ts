"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { postAction, type ActionSigner } from "./appActions";
import type { LocalAmount } from "./api";

/// Sales the shop saves without the customer. Each one is kept on this phone
/// first and sent right after, so a dropped network never loses a sale.
export interface QuickSale {
  id: string;
  amountUSD: number;
  local: LocalAmount | null;
  seller: string | null;
  timestamp: string;
  cancelledAt: string | null;
  /// The customer confirmed it with a sales person. It goes on QIE from the owner's phone.
  customerConfirmed?: boolean;
  /// Still on this phone, not sent yet.
  waiting?: boolean;
}

interface Queued {
  shop: string;
  id: string;
  amount: string;
  local?: LocalAmount;
  seller?: string;
  /// The shop a sales person sells for. They sign with their own key.
  forShop?: string;
  at: number;
}

type Shop = ActionSigner & { mode: "wallet" | "device" | null };

const KEY = "veriga.quickQueue.v1";

function readQueue(): Queued[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writeQueue(q: Queued[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(q));
    return true;
  } catch {
    return false;
  }
}

const drop = (id: string) => writeQueue(readQueue().filter((x) => x.id !== id));
const mine = (shop?: string) => readQueue().filter((x) => x.shop.toLowerCase() === shop?.toLowerCase());
const send = (signer: Shop, { shop: _shop, ...sale }: Queued) => postAction<{ sale: QuickSale }>("/growth/quick", signer, "quick.create", sale);

/// The server looked at it and said no, so sending it again can't help.
const refused = (e: unknown) => [400, 403, 409].includes((e as { status?: number })?.status ?? 0);

/// Saves a sale. "waiting" means it is safe on this phone and will be sent later.
export async function saveQuickSale(signer: Shop, sale: Omit<Queued, "shop" | "at">): Promise<"sent" | "waiting"> {
  if (!signer.address) throw new Error("Open your shop on this phone first.");
  const item: Queued = { ...sale, shop: signer.address, at: Date.now() };
  // A wallet asks its owner to sign, so it can't send by itself later.
  const queued = signer.mode === "device" && writeQueue([...readQueue().filter((x) => x.id !== item.id), item]);
  try {
    await send(signer, item);
    if (queued) drop(item.id);
    return "sent";
  } catch (e) {
    if (queued && !refused(e)) return "waiting";
    if (queued) drop(item.id);
    throw e;
  }
}

export async function removeQuickSale(signer: Shop, id: string, forShop?: string) {
  const waiting = readQueue().some((x) => x.id === id);
  drop(id);
  try {
    await postAction(`/growth/quick/${id}/cancel`, signer, "quick.cancel", { id, forShop });
  } catch (e) {
    // It never reached the server, so taking it off this phone was enough.
    if (!waiting) throw e;
  }
}

let sending = false;
async function sendWaiting(signer: Shop): Promise<number> {
  if (sending || signer.mode !== "device") return 0;
  sending = true;
  let sent = 0;
  try {
    for (const item of mine(signer.address)) {
      if (!readQueue().some((x) => x.id === item.id)) continue; // removed meanwhile
      try {
        await send(signer, item);
      } catch (e) {
        if (!refused(e)) break;
      }
      drop(item.id);
      sent++;
    }
  } finally {
    sending = false;
  }
  return sent;
}

/// Sends anything still waiting as soon as the phone is back online.
export function useSendWaiting(signer: Shop) {
  const client = useQueryClient();
  useEffect(() => {
    if (signer.mode !== "device" || !signer.address) return;
    const go = () => {
      if (!mine(signer.address).length) return;
      void sendWaiting(signer).then((n) => {
        if (n) void client.invalidateQueries({ queryKey: ["quick", signer.address] });
      });
    };
    go();
    const timer = setInterval(go, 20_000);
    window.addEventListener("online", go);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", go);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signer.mode, signer.address]);
}

/// The shop's own list. It is private, so it is signed: a shop on this phone
/// loads it silently, a wallet shop taps once because the wallet asks to sign.
export function useQuickSales(signer: Shop, forShop?: string) {
  const [opened, setOpened] = useState(false);
  const auto = signer.mode === "device";
  const q = useQuery({
    queryKey: ["quick", signer.address, forShop],
    queryFn: () =>
      forShop
        ? postAction<{ sales: QuickSale[]; sellers?: Record<string, string> }>("/growth/team/sales", signer, "sales.list", { forShop })
        : postAction<{ sales: QuickSale[]; sellers?: Record<string, string> }>("/growth/quick/list", signer, "quick.list", {}),
    enabled: Boolean(signer.address && (auto || opened)),
    refetchInterval: auto ? 30_000 : false,
    refetchOnWindowFocus: auto,
    retry: auto ? 3 : false,
  });
  const [waiting, setWaiting] = useState<QuickSale[]>([]);
  useEffect(() => {
    const read = () =>
      setWaiting(mine(signer.address).map((x) => ({ id: x.id, amountUSD: Number(x.amount) / 1e6, local: x.local ?? null, seller: x.seller ?? null, timestamp: new Date(x.at).toISOString(), cancelledAt: null, waiting: true })));
    read();
    const timer = setInterval(read, 3_000);
    return () => clearInterval(timer);
  }, [signer.address, q.dataUpdatedAt]);

  const saved = q.data?.sales ?? [];
  const known = new Set(saved.map((s) => s.id));
  return {
    all: [...waiting.filter((w) => !known.has(w.id)), ...saved],
    sellers: q.data?.sellers ?? {},
    locked: !auto && !q.data,
    loading: q.isFetching,
    error: q.error,
    open: () => (opened ? void q.refetch() : setOpened(true)),
    refetch: q.refetch,
  };
}
