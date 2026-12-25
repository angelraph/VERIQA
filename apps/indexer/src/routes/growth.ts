import { Router, type Response } from "express";
import { getAddress, isAddress } from "viem";
import { db } from "../db";
import { baseUnitsToUSD } from "../trust/deriveInputs";
import { verifyAction } from "../growth/auth";
import { computeToday, typedTotals, visitState, weeklyLeaders } from "../growth/compute";
import { decodeProfileURI, referrerOf } from "../growth/profile";
import { checkDebtAmount, loadLocalAmounts, type LocalAmount } from "../growth/saleLocal";
import { getRates } from "./fx";
import { notifyMerchant, pushConfigured, vapidPublicKey } from "../growth/push";
import { resolveMerchantParam } from "./merchants";
import { flaggedWallets, teamWallets } from "./traction";

/// Features that make Veriga worth opening every day and worth passing on:
/// today's summary, referrals, loyalty rewards, the debt book, shops of the
/// week and sale alerts. Everything that changes data is signed by the key
/// that owns the shop (or, for a debt, the customer's phone).
export const growthRouter = Router();

const bad = (res: Response, status: number, error: string) => res.status(status).json({ error });

async function requireMerchant(wallet: `0x${string}`) {
  return db.merchant.findUnique({ where: { wallet }, select: { wallet: true, profileURI: true, qieName: true } });
}

const MAX_DEBT_UNITS = 5_000n * 1_000_000n; // same ceiling as a cash sale

// Today

growthRouter.get("/today/:merchant", async (req, res) => {
  const wallet = await resolveMerchantParam(req.params.merchant);
  if (!wallet) return bad(res, 404, "shop not found");
  const tz = Number(req.query.tz ?? 0);
  const since = new Date(Date.now() - 8 * 86_400_000);
  const [recent, openDebts] = await Promise.all([
    db.payment.findMany({ where: { merchantWallet: wallet, timestamp: { gte: since } }, select: { payer: true, amount: true, timestamp: true, merchantWallet: true, invoiceRef: true } }),
    db.debt.findMany({ where: { merchantWallet: wallet, settledAt: null }, select: { amount: true, localCurrency: true, localAmount: true } }),
  ]);
  // "New customer" needs to know who came before, so pull earlier payers too.
  const earlier = await db.payment.findMany({
    where: { merchantWallet: wallet, timestamp: { lt: since } },
    select: { payer: true, amount: true, timestamp: true },
    distinct: ["payer"],
  });
  const localOf = await loadLocalAmounts(recent);
  const summary = computeToday([...earlier, ...recent.map((p) => ({ ...p, local: localOf(p) }))], tz);
  res.json({
    ...summary,
    owed: { count: openDebts.length, amountUSD: Math.round(openDebts.reduce((s, d) => s + baseUnitsToUSD(d.amount), 0) * 100) / 100, typed: typedTotals(openDebts.map((d) => ({ amount: d.amount, local: debtLocal(d) }))) },
  });
});

// Referrals

growthRouter.get("/referrals/:merchant", async (req, res) => {
  const wallet = await resolveMerchantParam(req.params.merchant);
  if (!wallet) return bad(res, 404, "shop not found");
  const me = wallet.toLowerCase();
  const all = await db.merchant.findMany({ select: { wallet: true, profileURI: true, qieName: true, createdAt: true } });
  const mine = all.filter((m) => referrerOf(m.profileURI) === me && m.wallet.toLowerCase() !== me);
  const counts = await db.payment.groupBy({ by: ["merchantWallet"], where: { merchantWallet: { in: mine.map((m) => m.wallet) } }, _count: { _all: true } });
  const salesBy = new Map(counts.map((c) => [c.merchantWallet, c._count._all]));
  res.json({
    shops: mine
      .map((m) => ({ wallet: m.wallet, name: m.qieName ?? decodeProfileURI(m.profileURI).name, createdAt: m.createdAt, sales: salesBy.get(m.wallet) ?? 0 }))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
  });
});

// Loyalty

growthRouter.get("/reward/:merchant", async (req, res) => {
  const wallet = await resolveMerchantParam(req.params.merchant);
  if (!wallet) return bad(res, 404, "shop not found");
  const r = await db.shopReward.findUnique({ where: { merchantWallet: wallet } });
  res.json({ reward: r ? { everyN: r.everyN, text: r.text } : null });
});

growthRouter.post("/reward", async (req, res) => {
  const v = await verifyAction(req.body, "reward.set");
  if (!v.ok) return bad(res, 401, v.reason);
  if (!(await requireMerchant(v.signer))) return bad(res, 403, "only a registered shop can set a reward");
  const p = v.payload as { everyN?: unknown; text?: unknown };
  const everyN = Number(p.everyN);
  const text = typeof p.text === "string" ? p.text.trim().slice(0, 80) : "";
  if (everyN === 0) {
    await db.shopReward.deleteMany({ where: { merchantWallet: v.signer } });
    return res.json({ reward: null });
  }
  if (!Number.isInteger(everyN) || everyN < 2 || everyN > 50 || text.length < 2) return bad(res, 400, "pick a visit count from 2 to 50 and describe the reward");
  const r = await db.shopReward.upsert({ where: { merchantWallet: v.signer }, update: { everyN, text }, create: { merchantWallet: v.signer, everyN, text } });
  res.json({ reward: { everyN: r.everyN, text: r.text } });
});

growthRouter.get("/visits/:merchant/:customer", async (req, res) => {
  const wallet = await resolveMerchantParam(req.params.merchant);
  if (!wallet || !isAddress(req.params.customer)) return bad(res, 400, "bad shop or customer");
  const customer = getAddress(req.params.customer);
  const [visits, reward] = await Promise.all([
    db.payment.count({ where: { merchantWallet: wallet, payer: { in: [customer, customer.toLowerCase()] } } }),
    db.shopReward.findUnique({ where: { merchantWallet: wallet } }),
  ]);
  res.json(visitState(visits, reward && { everyN: reward.everyN, text: reward.text }));
});

// Shops of the week

growthRouter.get("/leaderboard", async (_req, res) => {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [payments, merchants] = await Promise.all([
    db.payment.findMany({ where: { timestamp: { gte: since } }, select: { merchantWallet: true, payer: true, timestamp: true } }),
    db.merchant.findMany({ select: { wallet: true, profileURI: true, qieName: true } }),
  ]);
  const byWallet = new Map(merchants.map((m) => [m.wallet, m]));
  const leaders = weeklyLeaders(payments, merchants.map((m) => m.wallet), new Set([...teamWallets(), ...flaggedWallets()]));
  res.json({
    leaders: leaders.map((l, i) => {
      const m = byWallet.get(l.wallet);
      const profile = decodeProfileURI(m?.profileURI);
      return { rank: i + 1, ...l, name: m?.qieName ?? profile.name, category: profile.category ?? null, city: profile.city ?? null };
    }),
  });
});

// Debt book

/// Null for debts written before the typed amount was kept.
function debtLocal(d: { localCurrency: string | null; localAmount: number | null }): LocalAmount | null {
  return d.localCurrency && d.localAmount !== null ? { currency: d.localCurrency, amount: d.localAmount } : null;
}

function debtView(d: { id: string; merchantWallet: string; customerLabel: string; customerWallet: string | null; amount: string; localCurrency: string | null; localAmount: number | null; note: string; createdAt: Date; confirmedAt: Date | null; settledAt: Date | null }) {
  return {
    id: d.id,
    merchant: d.merchantWallet,
    customerLabel: d.customerLabel,
    customerWallet: d.customerWallet,
    amountUSD: baseUnitsToUSD(d.amount),
    local: debtLocal(d),
    note: d.note,
    createdAt: d.createdAt,
    confirmedAt: d.confirmedAt,
    settledAt: d.settledAt,
  };
}

growthRouter.post("/debts", async (req, res) => {
  const v = await verifyAction(req.body, "debt.create");
  if (!v.ok) return bad(res, 401, v.reason);
  if (!(await requireMerchant(v.signer))) return bad(res, 403, "only a registered shop can record a debt");
  const p = v.payload as { id?: unknown; amount?: unknown; customerLabel?: unknown; note?: unknown; local?: unknown };
  if (typeof p.id !== "string" || !/^[0-9a-f]{32}$/.test(p.id)) return bad(res, 400, "bad id");
  let units: bigint;
  try {
    units = BigInt(String(p.amount));
  } catch {
    return bad(res, 400, "bad amount");
  }
  if (units <= 0n || units > MAX_DEBT_UNITS) return bad(res, 400, "amount must be between $0 and $5,000");
  const existing = await db.debt.findUnique({ where: { id: p.id } });
  if (existing) return res.json({ debt: debtView(existing) });
  const local = p.local ? checkDebtAmount(p.local, units, (await getRates())?.rates ?? {}) : null;
  const d = await db.debt.create({
    data: {
      id: p.id,
      merchantWallet: v.signer,
      amount: units.toString(),
      localCurrency: local?.currency,
      localAmount: local?.amount,
      customerLabel: typeof p.customerLabel === "string" ? p.customerLabel.trim().slice(0, 40) : "",
      note: typeof p.note === "string" ? p.note.trim().slice(0, 120) : "",
      merchantSig: req.body.signature,
    },
  });
  res.json({ debt: debtView(d) });
});

/// The shop's own debt list. Signed, because names and amounts are private.
growthRouter.post("/debts/list", async (req, res) => {
  const v = await verifyAction(req.body, "debt.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const debts = await db.debt.findMany({ where: { merchantWallet: v.signer }, orderBy: { createdAt: "desc" }, take: 300 });
  res.json({ debts: debts.map(debtView) });
});

/// What the customer sees from the shop's link: enough to confirm, nothing else.
growthRouter.get("/debts/:id", async (req, res) => {
  if (!/^[0-9a-f]{32}$/.test(req.params.id)) return bad(res, 400, "bad id");
  const d = await db.debt.findUnique({ where: { id: req.params.id } });
  if (!d) return bad(res, 404, "not found");
  const m = await db.merchant.findUnique({ where: { wallet: d.merchantWallet }, select: { profileURI: true, qieName: true } });
  res.json({ debt: { ...debtView(d), customerLabel: undefined }, shop: m?.qieName ?? decodeProfileURI(m?.profileURI).name });
});

growthRouter.post("/debts/:id/confirm", async (req, res) => {
  const v = await verifyAction(req.body, "debt.confirm");
  if (!v.ok) return bad(res, 401, v.reason);
  const d = await db.debt.findUnique({ where: { id: req.params.id } });
  if (!d || (v.payload as { id?: string }).id !== d.id) return bad(res, 404, "not found");
  if (d.merchantWallet.toLowerCase() === v.signer.toLowerCase()) return bad(res, 400, "the customer confirms this on their own phone");
  if (d.customerWallet && d.customerWallet !== v.signer) return bad(res, 409, "another phone already confirmed this");
  const updated = d.customerWallet
    ? d
    : await db.debt.update({ where: { id: d.id }, data: { customerWallet: v.signer, customerSig: req.body.signature, confirmedAt: new Date() } });
  res.json({ debt: debtView(updated) });
});

growthRouter.post("/debts/:id/settle", async (req, res) => {
  const v = await verifyAction(req.body, "debt.settle");
  if (!v.ok) return bad(res, 401, v.reason);
  const d = await db.debt.findUnique({ where: { id: req.params.id } });
  if (!d || (v.payload as { id?: string }).id !== d.id) return bad(res, 404, "not found");
  if (d.merchantWallet !== v.signer) return bad(res, 403, "only the shop can mark this paid");
  const updated = d.settledAt ? d : await db.debt.update({ where: { id: d.id }, data: { settledAt: new Date() } });
  res.json({ debt: debtView(updated) });
});

// Sale alerts

growthRouter.get("/push/key", (_req, res) => {
  res.json({ enabled: pushConfigured(), publicKey: vapidPublicKey() });
});

growthRouter.post("/push/subscribe", async (req, res) => {
  if (!pushConfigured()) return bad(res, 503, "alerts are not switched on yet");
  const v = await verifyAction(req.body, "push.subscribe");
  if (!v.ok) return bad(res, 401, v.reason);
  if (!(await requireMerchant(v.signer))) return bad(res, 403, "only a registered shop can get sale alerts");
  const p = v.payload as { endpoint?: unknown; p256dh?: unknown; auth?: unknown };
  if (typeof p.endpoint !== "string" || !/^https:\/\//.test(p.endpoint) || p.endpoint.length > 1000 || typeof p.p256dh !== "string" || typeof p.auth !== "string") {
    return bad(res, 400, "bad subscription");
  }
  await db.pushSub.upsert({
    where: { endpoint: p.endpoint },
    update: { merchantWallet: v.signer, p256dh: p.p256dh, auth: p.auth },
    create: { endpoint: p.endpoint, merchantWallet: v.signer, p256dh: p.p256dh, auth: p.auth },
  });
  const sent = await notifyMerchant(v.signer, { title: "Sale alerts are on 🔔", body: "You'll hear from Veriga each time a customer confirms a sale.", url: "/dashboard/today", tag: "veriga-welcome" });
  res.json({ ok: true, sent });
});

growthRouter.post("/push/unsubscribe", async (req, res) => {
  const endpoint = req.body?.endpoint;
  if (typeof endpoint !== "string") return bad(res, 400, "bad subscription");
  await db.pushSub.deleteMany({ where: { endpoint } });
  res.json({ ok: true });
});
