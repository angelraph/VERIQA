import { createPublicClient, createWalletClient, fallback, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { activeChain, contractAddresses, readUrls } from "@veriga/shared";
import { normalizePrivateKey } from "./keys";

const rpcUrl = process.env.QIE_MAINNET_RPC || activeChain.rpcUrls.default.http[0];

export const publicClient = createPublicClient({
  chain: activeChain,
  // Moves on to the next QIE server quickly instead of making a shop wait. The last
  // one gets more time, so a big batch still goes through on a slow day.
  transport: fallback(readUrls(rpcUrl).map((u, i, all) => http(u, { timeout: i === all.length - 1 ? 25_000 : 4_000, retryCount: 0 })), { retryCount: 1 }),
  // QIE makes a block about every 3.6 seconds. Checking each second means a sale
  // shows as recorded almost as soon as it is.
  pollingInterval: 1_000,
});

/// Reads events from one server only. A second server could be a few blocks behind
/// and answer "nothing here", and those sales would be skipped for good.
export const eventClient = createPublicClient({ chain: activeChain, transport: http(rpcUrl) });

/// Only constructed when UPDATER_PRIVATE_KEY is set, read paths (the poller,
/// the API server) never need it. Only the score/volume publishing job does.
export function getUpdaterWalletClient() {
  const key = normalizePrivateKey(process.env.UPDATER_PRIVATE_KEY) ?? normalizePrivateKey(process.env.RELAYER_PRIVATE_KEY);
  if (!key) {
    throw new Error("No score publisher key is set (UPDATER_PRIVATE_KEY or RELAYER_PRIVATE_KEY).");
  }
  const account = privateKeyToAccount(key);
  return createWalletClient({
    account,
    chain: activeChain,
    transport: http(rpcUrl),
  });
}

export function requireAddress(name: keyof typeof contractAddresses): Address {
  const address = contractAddresses[name];
  if (!address) {
    throw new Error(`${name} address is not configured. Set it in apps/indexer/.env after deploying contracts.`);
  }
  return address;
}
