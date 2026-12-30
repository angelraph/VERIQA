import type { Response } from "express";
import { contractAddresses, merchantRegistryAbi } from "@veriga/shared";
import { publicClient } from "../chainClient";
import { db } from "../db";
import { syncNow } from "../sync";

const known = async (wallet: string) => (await db.merchant.findUnique({ where: { wallet }, select: { wallet: true } })) !== null;

/// "new" is a shop that opened on QIE seconds ago and hasn't been read yet.
export async function shopState(wallet: string, waitMs = 8_000): Promise<"shop" | "new" | "none"> {
  if (await known(wallet)) return "shop";
  if (!contractAddresses.merchantRegistry) return "none";
  const onQie = await publicClient
    .readContract({ address: contractAddresses.merchantRegistry, abi: merchantRegistryAbi, functionName: "isMerchant", args: [wallet as `0x${string}`] })
    .catch(() => null);
  if (onQie === false) return "none";
  const end = Date.now() + waitMs;
  do {
    await syncNow().catch(() => undefined);
    if (await known(wallet)) return "shop";
    await new Promise((r) => setTimeout(r, 700));
  } while (onQie && Date.now() < end);
  return "new";
}

/// Answers for the route when the signer isn't a shop. A new shop is asked to
/// try again, not refused, so its phone keeps the first sale and sends it again.
export async function needShop(res: Response, wallet: string, refusal: string): Promise<boolean> {
  const s = await shopState(wallet);
  if (s === "none") res.status(403).json({ error: refusal });
  if (s === "new") res.status(503).json({ error: "Your shop is being set up. Try again in a few seconds." });
  return s === "shop";
}
