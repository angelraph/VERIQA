import { getAddress, isAddress, isHex, verifyTypedData, type Hex } from "viem";
import { ACTION_TYPES, actionDomain, activeChain } from "@veriga/shared";

/// A signed app action from a shop or customer phone. The signature proves the
/// request came from the key that owns the shop or the receipt, with no
/// accounts or passwords. issuedAt stops an old signature being replayed later.
export interface SignedAction {
  signer: string;
  action: string;
  payload: string;
  issuedAt: number | string;
  signature: string;
}

export const MAX_AGE_SECONDS = 15 * 60;

export async function verifyAction(
  body: Partial<SignedAction> | undefined,
  expectedAction: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  chainId: number = activeChain.id
): Promise<{ ok: true; signer: `0x${string}`; payload: unknown } | { ok: false; reason: string }> {
  if (!body || typeof body.signer !== "string" || !isAddress(body.signer) || typeof body.signature !== "string" || !isHex(body.signature)) {
    return { ok: false, reason: "missing signature" };
  }
  if (body.action !== expectedAction || typeof body.payload !== "string" || body.payload.length > 4000) {
    return { ok: false, reason: "wrong action" };
  }
  const issuedAt = Number(body.issuedAt);
  if (!Number.isFinite(issuedAt) || Math.abs(nowSeconds - issuedAt) > MAX_AGE_SECONDS) {
    return { ok: false, reason: "signature expired, try again" };
  }
  const signer = getAddress(body.signer);
  let valid = false;
  try {
    valid = await verifyTypedData({
      address: signer,
      domain: actionDomain(chainId),
      types: ACTION_TYPES,
      primaryType: "VerigaAction",
      message: { action: body.action, payload: body.payload, issuedAt: BigInt(issuedAt) },
      signature: body.signature as Hex,
    });
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "bad signature" };
  let payload: unknown;
  try {
    payload = JSON.parse(body.payload);
  } catch {
    return { ok: false, reason: "bad payload" };
  }
  return { ok: true, signer, payload };
}
