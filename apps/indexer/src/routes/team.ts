import type { TeamMember } from "@prisma/client";
import { Router, type Response } from "express";
import { getAddress, isAddress } from "viem";
import { db } from "../db";
import { shopState } from "../growth/shop";
import { verifyAction } from "../growth/auth";
import { checkDebtAmount } from "../growth/saleLocal";
import { decodeProfileURI } from "../growth/profile";
import { ledgerOn, signedRecord } from "../ledger";
import { notifyMerchant } from "../growth/push";
import { MAX_ONCHAIN_UNITS, MAX_RECORD_UNITS, memberId, memberOf } from "../growth/team";
import { SharedRateLimiter } from "../relayer/sharedLimiter";
import { baseUnitsToUSD } from "../trust/deriveInputs";
import { getRates } from "./fx";

/// The people who sell for a shop. Each one signs with a key made on their own
/// phone and never sees the shop's key. The owner approves them, and can remove
/// any one of them from anywhere without touching the others.
export const teamRouter = Router();

const joins = new SharedRateLimiter("team-join", 30, 3_600_000);
const MAX_TEAM = 200;
const REF = /^0x[0-9a-f]{64}$/;
const WEEK_MS = 7 * 86_400_000;

const bad = (res: Response, status: number, error: string) => res.status(status).json({ error });
const state = (m: TeamMember | null) => (!m ? "none" : m.removedAt ? "removed" : m.approvedAt ? "active" : "waiting");
const shopName = (s: { qieName: string | null; profileURI: string }) => s.qieName ?? decodeProfileURI(s.profileURI).name;
const wallet = (raw: unknown) => (typeof raw === "string" && isAddress(raw) ? getAddress(raw) : null);

teamRouter.post("/join", async (req, res) => {
  const v = await verifyAction(req.body, "team.join");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { shop?: unknown; name?: unknown };
  const shop = wallet(p.shop);
  const name = typeof p.name === "string" ? p.name.trim().slice(0, 40) : "";
  if (!shop || name.length < 2) return bad(res, 400, "bad shop or name");
  if (shop === v.signer) return bad(res, 400, "this phone already owns that shop");
  if ((await shopState(shop)) === "new") return bad(res, 503, "This shop is being set up. Try again in a few seconds.");
  const found = await db.merchant.findUnique({ where: { wallet: shop }, select: { qieName: true, profileURI: true } });
  if (!found) return bad(res, 404, "shop not found");
  const id = memberId(shop, v.signer);
  const existing = await db.teamMember.findUnique({ where: { id } });
  if (existing && state(existing) !== "removed") return res.json({ state: state(existing), shop: shopName(found) });
  if (!(await joins.take(shop))) return bad(res, 429, "too many people asked to join just now, try again later");
  if ((await db.teamMember.count({ where: { merchantWallet: shop, removedAt: null } })) >= MAX_TEAM) return bad(res, 409, "this shop's team is full");
  // Someone who was removed can ask again, but the owner has to approve again.
  await db.teamMember.upsert({
    where: { id },
    update: { name, askedAt: new Date(), approvedAt: null, removedAt: null },
    create: { id, merchantWallet: shop, memberWallet: v.signer, name },
  });
  await notifyMerchant(shop, { title: `${name} wants to sell for your shop`, body: "Open Veriga to approve or refuse.", url: "/dashboard/today", tag: `join-${v.signer.slice(2, 14)}` });
  res.json({ state: "waiting", shop: shopName(found) });
});

/// A sales person's phone asking whether it may still sell.
teamRouter.post("/me", async (req, res) => {
  const v = await verifyAction(req.body, "me.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const shop = wallet((v.payload as { shop?: unknown } | null)?.shop);
  if (!shop) return bad(res, 400, "bad shop");
  const m = await db.teamMember.findUnique({ where: { id: memberId(shop, v.signer) } });
  res.json({ state: state(m), name: m?.name ?? null });
});

teamRouter.post("/leave", async (req, res) => {
  const v = await verifyAction(req.body, "team.leave");
  if (!v.ok) return bad(res, 401, v.reason);
  const shop = wallet((v.payload as { shop?: unknown } | null)?.shop);
  if (!shop) return bad(res, 400, "bad shop");
  await db.teamMember.updateMany({ where: { id: memberId(shop, v.signer), removedAt: null }, data: { removedAt: new Date() } });
  res.json({ ok: true });
});

/// The owner's list: people waiting first.
teamRouter.post("/list", async (req, res) => {
  const v = await verifyAction(req.body, "team.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const members = await db.teamMember.findMany({ where: { merchantWallet: v.signer, removedAt: null }, orderBy: { askedAt: "desc" }, take: MAX_TEAM });
  const view = members.map((m) => ({ wallet: m.memberWallet, name: m.name, state: state(m), askedAt: m.askedAt }));
  res.json({ members: [...view.filter((m) => m.state === "waiting"), ...view.filter((m) => m.state !== "waiting")] });
});

teamRouter.post("/set", async (req, res) => {
  const v = await verifyAction(req.body, "team.set");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { member?: unknown; approve?: unknown };
  const member = wallet(p.member);
  if (!member || typeof p.approve !== "boolean") return bad(res, 400, "bad request");
  const id = memberId(v.signer, member);
  const now = new Date();
  // Approving never brings back someone who was removed in the meantime.
  const changed = p.approve
    ? await db.teamMember.updateMany({ where: { id, removedAt: null }, data: { approvedAt: now } })
    : await db.teamMember.updateMany({ where: { id, removedAt: null }, data: { removedAt: now } });
  if (!changed.count) return bad(res, 404, "not found");
  res.json({ ok: true });
});

/// Before a sales person shows a QR, the sale is written down here. Only a sale
/// on this list is put on QIE for the shop, and only for the same amount. The owner's own phone uses it too, for a sale too big for QIE.
teamRouter.post("/offer", async (req, res) => {
  const v = await verifyAction(req.body, "team.offer");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { forShop?: unknown; saleRef?: unknown; amount?: unknown; local?: unknown };
  const owner = p.forShop === v.signer && (await shopState(v.signer)) === "shop";
  const m = owner ? { merchantWallet: v.signer, name: "" } : await memberOf(p.forShop, v.signer);
  if (!m) return bad(res, 403, "you are not on this shop's team");
  const saleRef = typeof p.saleRef === "string" ? p.saleRef.toLowerCase() : "";
  if (!REF.test(saleRef)) return bad(res, 400, "bad sale");
  let units: bigint;
  try {
    units = BigInt(String(p.amount));
  } catch {
    return bad(res, 400, "bad amount");
  }
  if (units <= 0n || units > MAX_RECORD_UNITS) return bad(res, 400, "AmountTooLarge");
  const local = p.local ? checkDebtAmount(p.local, units, (await getRates())?.rates ?? {}) : null;
  const id = `${m.merchantWallet}:${saleRef}`.toLowerCase();
  const row = await db.saleSeller.upsert({
    where: { id },
    update: {},
    create: { id, merchantWallet: m.merchantWallet, saleRef, seller: m.name, memberWallet: v.signer, amount: units.toString(), localCurrency: local?.currency, localAmount: local?.amount, proof: signedRecord(m.merchantWallet, req.body) },
  });
  if (row.memberWallet !== v.signer) return bad(res, 409, "that sale is taken, try again");
  res.json({ ok: true });
});

/// A sales person sees only what they sold themselves, over the last week.
teamRouter.post("/sales", async (req, res) => {
  const v = await verifyAction(req.body, "sales.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const m = await memberOf((v.payload as { forShop?: unknown } | null)?.forShop, v.signer);
  if (!m) return bad(res, 403, "you are not on this shop's team");
  const rows = await db.quickSale.findMany({
    where: { merchantWallet: m.merchantWallet, memberWallet: v.signer, createdAt: { gte: new Date(Date.now() - WEEK_MS) } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 1000,
  });
  res.json({
    sales: rows.map((q) => ({
      id: q.id,
      amountUSD: baseUnitsToUSD(q.amount),
      local: q.localCurrency && q.localAmount !== null ? { currency: q.localCurrency, amount: q.localAmount } : null,
      seller: q.seller,
      timestamp: q.createdAt,
      cancelledAt: q.cancelledAt,
      customerConfirmed: q.confirmedAt !== null,
      txHash: q.ledgerTx,
    })),
  });
});

/// Team sales a customer confirmed that still have to be saved on QIE. Veriga
/// does it by itself. Only without SalesLedger does the owner's phone have to.
teamRouter.post("/todo", async (req, res) => {
  const v = await verifyAction(req.body, "todo.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const [team, waiting] = await Promise.all([
    db.teamMember.count({ where: { merchantWallet: v.signer, removedAt: null } }),
    db.pendingSale.findMany({ where: { merchant: v.signer, createdAt: { gte: new Date(Date.now() - 31 * 86_400_000) } }, orderBy: { createdAt: "desc" }, take: 5000 }),
  ]);
  const refs = waiting.map((w) => w.saleRef);
  const [offers, saved] = refs.length
    ? await Promise.all([
        db.saleSeller.findMany({ where: { merchantWallet: v.signer, saleRef: { in: refs }, memberWallet: { not: null } } }),
        db.payment.findMany({ where: { merchantWallet: v.signer, invoiceRef: { in: refs } }, select: { invoiceRef: true } }),
      ])
    : [[], []];
  const amounts = new Map(offers.map((o) => [o.saleRef, o.amount]));
  const done = new Set(saved.map((s) => s.invoiceRef));
  const soon = Math.floor(Date.now() / 1000) + 60;
  const open = waiting.filter((w) => amounts.get(w.saleRef) === w.amount && !done.has(w.saleRef) && Number(w.deadline) > soon);
  if (ledgerOn()) {
    // Confirmed before Veriga could do this itself.
    const older = open.filter((w) => !w.ledger).map((w) => w.saleRef);
    if (older.length) await db.pendingSale.updateMany({ where: { saleRef: { in: older } }, data: { ledger: true } });
    return res.json({ team, sales: [] });
  }
  res.json({
    team,
    sales: open
      .filter((w) => BigInt(w.amount) <= MAX_ONCHAIN_UNITS)
      .slice(0, 50)
      .map((w) => ({ saleRef: w.saleRef, customer: w.customer, amount: w.amount, deadline: w.deadline, customerSignature: w.customerSig })),
  });
});
