"use client";

import type { PrivateKeyAccount } from "viem/accounts";
import { postAction } from "./appActions";
import { getDeviceAccount, getTestCustomerAccount } from "./deviceKey";
import { siteOrigin } from "./share";

/// Bring a friend, on the friend's phone. The link says who sent them. It is
/// kept here until their first purchase is on record, then sent once.
const KEY = "veriga.friendOf.v1";
type Sent = Record<string, { from: string; saleRef?: string }>;

const read = (): Sent => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
};
const write = (v: Sent) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // private mode: nothing to remember
  }
};

export const friendLink = (shop: string, me: string) => `${siteOrigin()}/m/${shop}?friend=${me}`;

/// The same four letters on both phones, so the shop knows it's the right person.
export const friendCode = (wallet: string) => wallet.slice(-4).toUpperCase();

/// True when this phone was sent by someone else. The first sender counts.
export function rememberFriend(shop: string, from: string | null): boolean {
  if (!from || !/^0x[0-9a-fA-F]{40}$/.test(from)) return false;
  const own = [shop, getDeviceAccount()?.address, getTestCustomerAccount()?.address].map((a) => a?.toLowerCase());
  if (own.includes(from.toLowerCase())) return false;
  const all = read();
  if (!all[shop.toLowerCase()]) write({ ...all, [shop.toLowerCase()]: { from } });
  return true;
}

export function rememberFriendSale(shop: string, saleRef: string) {
  const all = read();
  const one = all[shop.toLowerCase()];
  if (one && !one.saleRef) write({ ...all, [shop.toLowerCase()]: { ...one, saleRef } });
}

/// Safe to call often: it does nothing when there is nothing to send, and a
/// lost connection only means it tries again next time.
export async function claimFriends(acct: PrivateKeyAccount | null): Promise<void> {
  if (!acct) return;
  for (const [merchant, { from, saleRef }] of Object.entries(read())) {
    if (!saleRef) continue;
    try {
      await postAction("/growth/friends/claim", acct, "friend.claim", { merchant, from, saleRef });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status !== 400 && status !== 409) continue;
    }
    const { [merchant]: _done, ...rest } = read();
    write(rest);
  }
}
