import { Router } from "express";
import { db } from "../db";
import { baseUnitsToUSD } from "../trust/deriveInputs";
import { referrerOf } from "../growth/profile";

export const tractionRouter = Router();

/// Wallets controlled by the Veriga team (deployer, relayer, test wallets),
/// from TEAM_WALLETS (comma-separated). Their activity is shown separately and
/// never counted as organic traction.
export function teamWallets(): Set<string> {
  return new Set(
    (process.env.TEAM_WALLETS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/// Wallets excluded because on-chain evidence shows them used to fake activity
/// (one actor behind a "merchant" and its "customers"), not because Veriga's
/// team controls them. Kept separate from TEAM_WALLETS so the public count
/// says why each wallet was excluded, and the merchant stays visible (just
/// marked) instead of disappearing from the directory.
export function flaggedWallets(): Set<string> {
  return new Set(
    (process.env.FLAGGED_WALLETS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

export const CASH_SALE_CAP_USD = 5_000;

export interface TractionPayment {
  receiptId: string;
  merchantWallet: string;
  payer: string;
  amount: string;
  tier: number;
  method: number;
  timestamp: Date;
  repaidToPool: string;
  txHash: string;
}

/// Organic = not a team wallet (as payer or merchant), and not a merchant paying
/// itself or another shop it might control. Only a wallet that was already a shop
/// when it paid counts as one, so a customer who later opens a shop keeps the
/// purchases they made before.
export function computeTraction(
  payments: TractionPayment[],
  merchants: { wallet: string; createdAt: Date }[],
  team: Set<string>,
  now = new Date(),
  flagged: Set<string> = new Set()
) {
  const openedAt = new Map(merchants.map((m) => [m.wallet.toLowerCase(), m.createdAt.getTime()]));
  const isOrganic = (p: TractionPayment) => {
    const payer = p.payer.toLowerCase();
    const merchant = p.merchantWallet.toLowerCase();
    if (team.has(payer) || team.has(merchant) || flagged.has(payer) || flagged.has(merchant)) return false;
    if (payer === merchant) return false;
    const opened = openedAt.get(payer);
    return opened === undefined || p.timestamp.getTime() < opened;
  };

  const organic = payments.filter(isOrganic);
  const weekAgo = now.getTime() - 7 * 86_400_000;

  // A cash sale can be any size and costs nothing to make up, so each one adds at
  // most this much here. One shop can't inflate the public total by itself.
  const sumUSD = (ps: TractionPayment[]) => ps.reduce((s, p) => s + (p.tier === 1 ? Math.min(baseUnitsToUSD(p.amount), CASH_SALE_CAP_USD) : baseUnitsToUSD(p.amount)), 0);
  const settled = organic.filter((p) => p.tier === 0);
  const attested = organic.filter((p) => p.tier === 1);
  const customers = new Set(organic.map((p) => p.payer.toLowerCase()));
  const merchantsWithSales = new Set(organic.map((p) => p.merchantWallet.toLowerCase()));
  const activeMerchants7d = new Set(
    organic.filter((p) => p.timestamp.getTime() >= weekAgo).map((p) => p.merchantWallet.toLowerCase())
  );

  const repeat = (() => {
    const byPair = new Map<string, number>();
    for (const p of organic) {
      const k = `${p.merchantWallet.toLowerCase()}|${p.payer.toLowerCase()}`;
      byPair.set(k, (byPair.get(k) ?? 0) + 1);
    }
    const custRepeat = new Set<string>();
    for (const [k, n] of byPair) if (n >= 2) custRepeat.add(k.split("|")[1]);
    return custRepeat.size;
  })();

  // Daily series for the last 30 days.
  const days: { date: string; receipts: number; customers: number; volumeUSD: number }[] = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    const key = d.toISOString().slice(0, 10);
    const dayPs = organic.filter((p) => p.timestamp.toISOString().slice(0, 10) === key);
    days.push({
      date: key,
      receipts: dayPs.length,
      customers: new Set(dayPs.map((p) => p.payer.toLowerCase())).size,
      volumeUSD: Math.round(sumUSD(dayPs) * 100) / 100,
    });
  }

  // Every organic sale is proof signed by two separate wallets: the shop and the
  // customer, whichever the two co-signed an EIP-712 attestation (a cash sale) or
  // the customer sent the settling transaction themselves. Because Veriga's
  // relayer submits attested sales on the shop's behalf, a block explorer sees
  // only the relayer as "sender" and understates real participation; the sale's
  // own two signer addresses, each linking straight to that transaction, are the
  // honest count and the one-click way to check it.
  const signerWallets = new Set([...merchantsWithSales, ...customers]);
  const signerEvents = [...organic]
    .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
    .slice(0, 200)
    .map((p) => ({
      receiptId: p.receiptId,
      txHash: p.txHash,
      timestamp: p.timestamp.toISOString(),
      merchantWallet: p.merchantWallet,
      payer: p.payer,
      amountUSD: Math.round(baseUnitsToUSD(p.amount) * 100) / 100,
      tier: p.tier === 0 ? "settled" as const : "attested" as const,
      method: (["qusdc", "qie", "cash"] as const)[p.method] ?? "qusdc",
    }));

  return {
    organic: {
      merchantsRegistered: [...openedAt.keys()].filter((m) => !team.has(m) && !flagged.has(m)).length,
      merchantsWithSales: merchantsWithSales.size,
      activeMerchants7d: activeMerchants7d.size,
      distinctCustomers: customers.size,
      repeatCustomers: repeat,
      receipts: organic.length,
      settledReceipts: settled.length,
      attestedReceipts: attested.length,
      settledVolumeUSD: Math.round(sumUSD(settled) * 100) / 100,
      attestedVolumeUSD: Math.round(sumUSD(attested) * 100) / 100,
      autoRepaidUSD: Math.round(organic.reduce((s, p) => s + baseUnitsToUSD(p.repaidToPool), 0) * 100) / 100,
    },
    excluded: {
      receipts: payments.length - organic.length,
      volumeUSD: Math.round((sumUSD(payments) - sumUSD(organic)) * 100) / 100,
      teamWalletCount: team.size,
      flaggedWalletCount: flagged.size,
    },
    daily: days,
    signers: {
      distinctWallets: signerWallets.size,
      events: signerEvents,
    },
  };
}

tractionRouter.get("/", async (_req, res) => {
  const [payments, merchants, advances] = await Promise.all([
    db.payment.findMany({
      select: {
        receiptId: true,
        merchantWallet: true,
        payer: true,
        amount: true,
        tier: true,
        method: true,
        timestamp: true,
        repaidToPool: true,
        txHash: true,
      },
    }),
    db.merchant.findMany({ select: { wallet: true, createdAt: true, profileURI: true } }),
    db.advance.findMany({ select: { principal: true, status: true, merchantWallet: true } }),
  ]);
  const team = teamWallets();
  const flagged = flaggedWallets();
  const t = computeTraction(payments, merchants, team, new Date(), flagged);
  const orgAdvances = advances.filter(
    (a) => !team.has(a.merchantWallet.toLowerCase()) && !flagged.has(a.merchantWallet.toLowerCase())
  );
  // Shops that signed up from another shop's customer screen or shared link.
  const referredShops = merchants.filter((m) => {
    const ref = referrerOf(m.profileURI);
    const wallet = m.wallet.toLowerCase();
    return ref !== null && ref !== wallet && !team.has(wallet) && !flagged.has(wallet);
  }).length;
  res.json({
    ...t,
    growth: { referredShops },
    credit: {
      advancesIssued: orgAdvances.length,
      lentUSD: Math.round(orgAdvances.reduce((s, a) => s + baseUnitsToUSD(a.principal), 0) * 100) / 100,
      closed: orgAdvances.filter((a) => a.status === "closed").length,
      open: orgAdvances.filter((a) => a.status === "open").length,
      defaulted: orgAdvances.filter((a) => a.status === "defaulted" || a.status === "closed_after_default").length,
    },
    generatedAt: new Date().toISOString(),
    method:
      "Organic excludes team wallets (TEAM_WALLETS), wallets flagged for faked activity (FLAGGED_WALLETS), merchants paying themselves, and payments where the payer was already a registered merchant at the time.",
  });
});
