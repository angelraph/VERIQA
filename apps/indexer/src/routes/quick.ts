import type { QuickSale } from "@prisma/client";
import { Router, type Response } from "express";
import { db } from "../db";
import { needShop } from "../growth/shop";
import { verifyAction } from "../growth/auth";
import { ledgerRef, sealOf, signedRecord } from "../ledger";
import { contractAddresses } from "@veriga/shared";
import { checkDebtAmount } from "../growth/saleLocal";
import { MAX_RECORD_UNITS, memberOf } from "../growth/team";
import { baseUnitsToUSD } from "../trust/deriveInputs";
import { getRates } from "./fx";

/// Sales the shop saves by itself, for a customer with no smartphone or no
/// time to scan. They are real sales in the shop's own record and count in all
/// of its totals. Each one goes on QIE as a seal that hides the amount. The trust
/// score, lender statements and public numbers use what a customer confirmed.
export const quickRouter = Router();

const bad = (res: Response, status: number, error: string) => res.status(status).json({ error });
/// A sale saved from its QR screen uses the QR's own 64-letter reference, so if
/// the customer still scans it, it is counted once, as confirmed.
const ID = /^([0-9a-f]{32}|[0-9a-f]{64})$/;
const REF = /^0x[0-9a-f]{64}$/;
const WEEK_MS = 7 * 86_400_000;
const PAGE = 1000;

const sellerName = (raw: unknown) => (typeof raw === "string" ? raw.trim().slice(0, 40) : "") || null;

/// A phone that was offline sends its sales later, with the time they happened.
function soldAt(raw: unknown): Date {
  const now = Date.now();
  return typeof raw === "number" && raw <= now && raw > now - WEEK_MS ? new Date(raw) : new Date(now);
}

const view = (q: QuickSale) => ({
  id: q.id,
  amountUSD: baseUnitsToUSD(q.amount),
  local: q.localCurrency && q.localAmount !== null ? { currency: q.localCurrency, amount: q.localAmount } : null,
  seller: q.seller,
  timestamp: q.createdAt,
  cancelledAt: q.cancelledAt,
  customerConfirmed: q.confirmedAt !== null,
  txHash: q.ledgerTx,
});

quickRouter.post("/", async (req, res) => {
  const v = await verifyAction(req.body, "quick.create");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { id?: unknown; amount?: unknown; local?: unknown; seller?: unknown; at?: unknown; forShop?: unknown };
  // A sales person signs with their own key and names the shop they sell for.
  const member = p.forShop === undefined ? null : await memberOf(p.forShop, v.signer);
  if (p.forShop !== undefined && !member) return bad(res, 403, "you are not on this shop's team");
  if (!member && !(await needShop(res, v.signer, "only a registered shop can save a sale"))) return;
  const merchantWallet = member?.merchantWallet ?? v.signer;
  if (typeof p.id !== "string" || !ID.test(p.id)) return bad(res, 400, "bad id");
  let units: bigint;
  try {
    units = BigInt(String(p.amount));
  } catch {
    return bad(res, 400, "bad amount");
  }
  if (units <= 0n || units > MAX_RECORD_UNITS) return bad(res, 400, "amount must be between $0 and $100,000,000");
  const local = p.local ? checkDebtAmount(p.local, units, (await getRates())?.rates ?? {}) : null;
  // The same sale sent twice, on a slow network, is saved once.
  const sale = await db.quickSale.upsert({
    where: { id: p.id },
    update: {},
    create: { id: p.id, merchantWallet, memberWallet: member?.memberWallet, amount: units.toString(), localCurrency: local?.currency, localAmount: local?.amount, seller: member?.name ?? sellerName(p.seller), createdAt: soldAt(p.at), proof: signedRecord(merchantWallet, req.body) },
  });
  if (sale.merchantWallet !== merchantWallet || (member && sale.memberWallet !== v.signer)) return bad(res, 409, "that id is taken, try again");
  res.json({ sale: view(sale) });
});

/// Signed, because only the shop may see these.
quickRouter.post("/list", async (req, res) => {
  const v = await verifyAction(req.body, "quick.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { page?: unknown; limit?: unknown } | null;
  // A busy shop's phone asks for the newest few hundred often, and for all of it rarely.
  const take = Number.isInteger(p?.limit) ? Math.min(PAGE, Math.max(1, Number(p?.limit))) : PAGE;
  const page = Number.isInteger(p?.page) && Number(p?.page) > 0 ? Math.min(Number(p?.page), 1000) : 0;
  const sales = await db.quickSale.findMany({ where: { merchantWallet: v.signer }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: page * take, take });
  const fromQr = sales.filter((s) => s.id.length === 64).map((s) => `0x${s.id}`);
  const [confirmed, named] = await Promise.all([
    fromQr.length ? db.payment.findMany({ where: { merchantWallet: v.signer, invoiceRef: { in: fromQr } }, select: { invoiceRef: true } }) : [],
    db.saleSeller.findMany({ where: { merchantWallet: v.signer }, orderBy: { createdAt: "desc" }, skip: page * take, take, select: { saleRef: true, seller: true } }),
  ]);
  const done = new Set(confirmed.map((c) => c.invoiceRef));
  res.json({
    sales: sales.filter((s) => !done.has(`0x${s.id}`)).map(view),
    sellers: Object.fromEntries(named.map((n) => [n.saleRef, n.seller])),
    more: sales.length === take || named.length === take,
  });
});

/// The signed record behind a seal, for the owner to show a lender. Whoever has it
/// can check it on QIE with verifyRecord, without trusting Veriga.
quickRouter.post("/proof", async (req, res) => {
  const v = await verifyAction(req.body, "quick.proof");
  if (!v.ok) return bad(res, 401, v.reason);
  const id = (v.payload as { id?: unknown } | null)?.id;
  const sale = typeof id === "string" ? await db.quickSale.findFirst({ where: { id, merchantWallet: v.signer } }) : null;
  if (!sale) return bad(res, 404, "not found");
  if (!sale.proof || !sale.ledgerTx) return bad(res, 409, "This sale is still on its way to QIE. Try again in a minute.");
  res.json({ shop: sale.merchantWallet, saleRef: ledgerRef(sale.id), record: sale.proof, seal: sealOf(sale.proof), txHash: sale.ledgerTx, contract: contractAddresses.salesLedger });
});

/// A cashier's phone names who is selling when it shows a confirmation QR.
quickRouter.post("/seller", async (req, res) => {
  const v = await verifyAction(req.body, "seller.set");
  if (!v.ok) return bad(res, 401, v.reason);
  if (!(await needShop(res, v.signer, "only a registered shop can do this"))) return;
  const p = v.payload as { saleRef?: unknown; seller?: unknown };
  const saleRef = typeof p.saleRef === "string" ? p.saleRef.toLowerCase() : "";
  const seller = sellerName(p.seller);
  if (!REF.test(saleRef) || !seller) return bad(res, 400, "bad sale or name");
  const id = `${v.signer}:${saleRef}`.toLowerCase();
  await db.saleSeller.upsert({ where: { id }, update: {}, create: { id, merchantWallet: v.signer, saleRef, seller } });
  res.json({ ok: true });
});

/// Takes a mistake out of the totals. It stays in the list as removed, so an
/// owner can see when a cashier removes a sale.
quickRouter.post("/:id/cancel", async (req, res) => {
  const v = await verifyAction(req.body, "quick.cancel");
  if (!v.ok) return bad(res, 401, v.reason);
  if ((v.payload as { id?: unknown } | null)?.id !== req.params.id) return bad(res, 404, "not found");
  // A sales person can take back only their own sale, and not one the customer
  // confirmed. The owner still sees it, marked as removed.
  const forShop = (v.payload as { forShop?: unknown }).forShop;
  const member = forShop === undefined ? null : await memberOf(forShop, v.signer);
  if (forShop !== undefined && !member) return bad(res, 403, "you are not on this shop's team");
  const mine = member ? { id: req.params.id, merchantWallet: member.merchantWallet, memberWallet: v.signer, confirmedAt: null } : { id: req.params.id, merchantWallet: v.signer };
  await db.quickSale.updateMany({ where: { ...mine, cancelledAt: null }, data: { cancelledAt: new Date(), ledgerTried: null, removedProof: signedRecord(mine.merchantWallet, req.body) } });
  const sale = await db.quickSale.findFirst({ where: mine });
  if (!sale) return bad(res, 404, "not found");
  res.json({ sale: view(sale) });
});
