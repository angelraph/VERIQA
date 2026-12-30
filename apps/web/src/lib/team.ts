"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { encodeFunctionData } from "viem";
import { paymentReceiptsAbi } from "@veriga/shared";
import { ADDR } from "./config";
import { postAction, type ActionSigner } from "./appActions";
import { isStaffDevice } from "./deviceKey";
import { useIdentity } from "./identity";
import type { LocalAmount } from "./api";

/// Selling for someone else's shop. This phone keeps its own key and only
/// remembers which shop approved it, so the shop's key never leaves the owner.
export interface Membership {
  shop: `0x${string}`;
  name: string;
}
export type TeamState = "none" | "waiting" | "active" | "removed";
export interface TeamPerson {
  wallet: `0x${string}`;
  name: string;
  state: TeamState;
  askedAt: string;
}

const KEY = "veriga.member.v1";
const JOINING = "veriga.joining.v1";
const listeners = new Set<() => void>();

const parse = (raw: string | null): Membership | null => {
  try {
    const v = JSON.parse(raw ?? "null");
    return v && /^0x[0-9a-fA-F]{40}$/.test(v.shop) && typeof v.name === "string" ? v : null;
  } catch {
    return null;
  }
};
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
function write(key: string, v: Membership | null) {
  try {
    if (v) localStorage.setItem(key, JSON.stringify(v));
    else localStorage.removeItem(key);
  } catch {
    // Private browsing: it lasts until this page closes.
  }
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  window.addEventListener("storage", l);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", l);
  };
}

export const setMembership = (v: Membership | null) => write(KEY, v);
/// Asked, not approved yet. Kept so closing the page doesn't lose the request.
export const setJoining = (v: Membership | null) => write(JOINING, v);
export const readJoining = () => parse(read(JOINING));

export function useMembership(): Membership | null {
  const raw = useSyncExternalStore(subscribe, () => read(KEY), () => null);
  return useMemo(() => parse(raw), [raw]);
}

/// Who is using this phone, and for which shop. On a sales person's phone the
/// phone's own key signs, even if a wallet happens to be connected.
export function useActor() {
  const own = useIdentity();
  const member = useMembership();
  const id = member && own.device ? { ...own, mode: "device" as const, address: own.device.address, signTypedData: own.device.signTypedData as typeof own.signTypedData } : own;
  return { id, member, shop: member?.shop ?? id.address };
}

export const joinTeamLink = (shop: string) => `${typeof window === "undefined" ? "" : window.location.origin}/join?shop=${shop}`;
/// Shown on both phones, so the owner approves the right person.
export const matchCode = (wallet: string) => wallet.slice(-4).toUpperCase();

export const askToJoin = (s: ActionSigner, shop: string, name: string) => postAction<{ state: TeamState; shop: string }>("/growth/team/join", s, "team.join", { shop, name });
export const fetchMyState = (s: ActionSigner, shop: string) => postAction<{ state: TeamState; name: string | null }>("/growth/team/me", s, "me.list", { shop });
export const leaveTeam = (s: ActionSigner, shop: string) => postAction("/growth/team/leave", s, "team.leave", { shop });
export const decideMember = (s: ActionSigner, member: string, approve: boolean) => postAction("/growth/team/set", s, "team.set", { member, approve });
export const announceOffer = (s: ActionSigner, forShop: string, o: { saleRef: string; amount: string; local?: LocalAmount }) => postAction("/growth/team/offer", s, "team.offer", { forShop, ...o });

/// The owner's team. A wallet shop opens it with a tap, because its wallet asks to sign.
export function useTeam(s: ActionSigner & { mode: "wallet" | "device" | null }, opts: { opened?: boolean; every?: number } = {}) {
  return useQuery({
    queryKey: ["team", s.address],
    queryFn: () => postAction<{ members: TeamPerson[] }>("/growth/team/list", s, "team.list", {}),
    enabled: Boolean(s.address && !isStaffDevice() && (s.mode === "device" || opts.opened)),
    refetchInterval: s.mode === "device" ? opts.every ?? false : false,
    refetchOnWindowFocus: s.mode === "device",
    staleTime: 10_000,
    retry: s.mode === "device" ? 2 : false,
  });
}

interface Todo {
  team: number;
  sales: { saleRef: `0x${string}`; customer: `0x${string}`; amount: string; deadline: string; customerSignature: `0x${string}` }[];
}
type Owner = ReturnType<typeof useIdentity>;

export function useTeamTodo(id: Owner, enabled: boolean) {
  return useQuery({
    queryKey: ["team-todo", id.address],
    queryFn: () => postAction<Todo>("/growth/team/todo", id, "todo.list", {}),
    enabled: Boolean(enabled && id.address),
    refetchInterval: (q) => (id.mode === "device" && q.state.data?.team ? 120_000 : false),
    refetchOnWindowFocus: id.mode === "device",
    staleTime: 60_000,
    retry: false,
  });
}

export function saveTeamSale(id: Owner, s: Todo["sales"][number]) {
  const data = encodeFunctionData({
    abi: paymentReceiptsAbi,
    functionName: "recordAttestedSale",
    args: [s.customer, BigInt(s.amount), s.saleRef, BigInt(s.deadline), s.customerSignature],
  });
  return id.send(ADDR.receipts, data);
}

/// Sales a customer confirmed with a sales person need the shop's own key to go
/// on QIE. The owner's phone does that by itself whenever Veriga is open.
export function useSaveTeamSales(id: Owner, enabled: boolean) {
  const client = useQueryClient();
  const todo = useTeamTodo(id, enabled && id.mode === "device");
  const tried = useRef(new Set<string>());
  const busy = useRef(false);
  useEffect(() => {
    const next = (todo.data?.sales ?? []).filter((s) => !tried.current.has(s.saleRef));
    if (!next.length || busy.current) return;
    busy.current = true;
    void (async () => {
      let saved = 0;
      for (const s of next) {
        tried.current.add(s.saleRef);
        try {
          await saveTeamSale(id, s);
          saved++;
        } catch (e) {
          // Busy or offline: stop here and try the rest again later.
          if (/rate limited|reach|waking/i.test(String((e as Error)?.message))) {
            tried.current.delete(s.saleRef);
            break;
          }
        }
      }
      busy.current = false;
      if (saved) for (const k of ["team-todo", "quick", "sales", "today", "merchant"]) void client.invalidateQueries({ queryKey: [k] });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todo.data]);
}
