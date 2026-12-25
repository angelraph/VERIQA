"use client";

import { ACTION_TYPES, actionDomain } from "@veriga/shared";
import { API_BASE, CHAIN_ID } from "./config";

/// Anything that can sign EIP-712: the phone key or a connected wallet (see useIdentity).
export type ActionSigner = {
  address: `0x${string}` | undefined;
  signTypedData: (args: any) => Promise<`0x${string}`>;
};

/// Signs an off-chain app action (reward, debt, alerts) with the shop's or
/// customer's own key. The API checks the signature, so no account is needed.
export async function signAction(signer: ActionSigner, action: string, payload: unknown) {
  if (!signer.address) throw new Error("Open your shop on this phone first.");
  const issuedAt = Math.floor(Date.now() / 1000);
  const body = { signer: signer.address, action, payload: JSON.stringify(payload), issuedAt };
  const signature = await signer.signTypedData({
    domain: actionDomain(CHAIN_ID),
    types: ACTION_TYPES,
    primaryType: "VerigaAction",
    message: { action, payload: body.payload, issuedAt: BigInt(issuedAt) },
  });
  return { ...body, signature };
}

async function send<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error ?? `Request failed (${res.status})`), { status: res.status });
  return json as T;
}

export async function postAction<T>(path: string, signer: ActionSigner, action: string, payload: unknown): Promise<T> {
  return send<T>(path, await signAction(signer, action, payload));
}

export function randomId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
