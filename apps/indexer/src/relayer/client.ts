import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { activeChain } from "@veriga/shared";
import { normalizePrivateKey } from "../keys";

const rpcUrl = process.env.QIE_MAINNET_RPC || activeChain.rpcUrls.default.http[0];

let warned = false;
export function relayerClient() {
  const key = normalizePrivateKey(process.env.RELAYER_PRIVATE_KEY);
  if (!key) {
    if (process.env.RELAYER_PRIVATE_KEY && !warned) {
      console.error("[relayer] RELAYER_PRIVATE_KEY is set but is not a valid private key, so relaying is off.");
      warned = true;
    }
    return null;
  }
  return createWalletClient({ account: privateKeyToAccount(key), chain: activeChain, transport: http(rpcUrl) });
}

/// Several servers can send from the relayer's wallet at the same moment and pick
/// the same transaction number. QIE takes one and refuses the other, so the other
/// just tries again with the next number.
export async function sendInTurn<T>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (e) {
      const text = `${(e as { details?: string })?.details ?? ""} ${(e as Error)?.message ?? ""}`;
      if (attempt >= 4 || !/nonce too low|nonce.*(used|lower)|replacement transaction underpriced/i.test(text)) throw e;
      await new Promise((r) => setTimeout(r, 300 * 2 ** attempt + Math.random() * 400));
    }
  }
}
