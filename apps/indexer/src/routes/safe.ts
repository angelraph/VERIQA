import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { db } from "../db";
import { verifyAction } from "../growth/auth";
import { loadLocalAmounts } from "../growth/saleLocal";
import { needShop } from "../growth/shop";
import { ledgerRef } from "../ledger";
import { SharedRateLimiter } from "../relayer/sharedLimiter";
import { baseUnitsToUSD } from "../trust/deriveInputs";
import { resolveMerchantParam } from "./merchants";

/// What brings a shop back after its phone is lost. Everything private arrives
/// already encrypted by the owner's phone, so this server can keep it but never
/// read it:
///  - the shop's key, sealed with the owner's passcode
///  - the names the owner gave to customers, sealed with the shop's key
///
/// The sealed key is handed out only to someone who knows the passcode. The phone
/// proves that with a "lock", a slow hash of the passcode that can't be used to
/// open the key itself. Only a hash of the lock is kept.
export const safeRouter = Router();

const bad = (res: Response, status: number, error: string) => res.status(status).json({ error });
const BACKUP = /^vb1\.\d{4,7}\.[\w-]{22}\.[\w-]{16}\.[\w-]{110}$/;
const LOCK = /^[0-9a-f]{64}$/;
const NAMES = /^vn1\.[\w-]{16}\.[\w-]{20,400000}$/;
const PAGE = 1000;

const HOUR = 3_600_000;
const perPersonAndShop = new SharedRateLimiter("safe-open", 10, HOUR);
const perPerson = new SharedRateLimiter("safe-person", 40, HOUR);
const perShop = new SharedRateLimiter("safe-shop", 100, 24 * HOUR);

const sha = (s: string) => createHash("sha256").update(s).digest();
export const hashLock = (wallet: string, lock: string) => sha(`${wallet.toLowerCase()}:${lock}`).toString("hex");
const device = (req: Request) => String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "unknown").split(",")[0].trim();

safeRouter.post("/save", async (req, res) => {
  const v = await verifyAction(req.body, "safe.save");
  if (!v.ok) return bad(res, 401, v.reason);
  if (!(await needShop(res, v.signer, "only a registered shop can do this"))) return;
  const p = v.payload as { backup?: unknown; lock?: unknown } | null;
  if (typeof p?.backup !== "string" || !BACKUP.test(p.backup) || typeof p.lock !== "string" || !LOCK.test(p.lock)) return bad(res, 400, "bad backup");
  const data = { backup: p.backup, lockHash: hashLock(v.signer, p.lock), backupAt: new Date() };
  await db.shopSafe.upsert({ where: { wallet: v.signer }, update: data, create: { wallet: v.signer, ...data } });
  res.json({ backupAt: data.backupAt });
});

safeRouter.post("/remove", async (req, res) => {
  const v = await verifyAction(req.body, "safe.remove");
  if (!v.ok) return bad(res, 401, v.reason);
  await db.shopSafe.updateMany({ where: { wallet: v.signer }, data: { backup: null, lockHash: null, backupAt: null } });
  res.json({ backupAt: null });
});

/// From a new phone, which has no key yet, so there is nothing to sign with. The
/// answer never says whether the shop has a backup or the passcode was wrong.
safeRouter.post("/open", async (req, res) => {
  const { shop, lock } = (req.body ?? {}) as { shop?: unknown; lock?: unknown };
  if (typeof shop !== "string" || shop.length > 80 || typeof lock !== "string" || !LOCK.test(lock)) return bad(res, 400, "bad request");
  const wallet = await resolveMerchantParam(shop);
  if (!wallet) return bad(res, 403, "no match");
  const who = device(req);
  if (!(await perPerson.take(who)) || !(await perPersonAndShop.take(`${who}:${wallet}`)) || !(await perShop.take(wallet))) return bad(res, 429, "too many tries, wait an hour");
  const row = await db.shopSafe.findUnique({ where: { wallet } });
  const right = timingSafeEqual(sha(row?.lockHash ?? ""), sha(hashLock(wallet, lock)));
  if (!row?.backup || !right) return bad(res, 403, "no match");
  res.json({ backup: row.backup });
});

/// The names are too long for a signed message, so the shop signs their hash.
safeRouter.post("/names", async (req, res) => {
  const v = await verifyAction(req.body, "safe.names");
  if (!v.ok) return bad(res, 401, v.reason);
  if (!(await needShop(res, v.signer, "only a registered shop can do this"))) return;
  const data = req.body.data;
  if (typeof data !== "string" || !NAMES.test(data) || (v.payload as { hash?: unknown } | null)?.hash !== sha(data).toString("hex")) return bad(res, 400, "bad names");
  const namesAt = new Date();
  await db.shopSafe.upsert({ where: { wallet: v.signer }, update: { names: data, namesAt }, create: { wallet: v.signer, names: data, namesAt } });
  res.json({ namesAt });
});

safeRouter.post("/list", async (req, res) => {
  const v = await verifyAction(req.body, "safe.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const row = await db.shopSafe.findUnique({ where: { wallet: v.signer } });
  res.json({ backupAt: row?.backupAt ?? null, names: row?.names ?? null, namesAt: row?.namesAt ?? null });
});

/// Every sale the shop ever made, a page at a time, with nothing left out. It
/// carries the signed record behind each seal, so the owner's own file can prove
/// those sales on QIE even without Veriga.
safeRouter.post("/history", async (req, res) => {
  const v = await verifyAction(req.body, "history.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { kind?: unknown; page?: unknown } | null;
  const page = Number.isInteger(p?.page) && Number(p?.page) > 0 ? Number(p?.page) : 0;
  if (p?.kind === "confirmed") {
    const rows = await db.payment.findMany({ where: { merchantWallet: v.signer }, orderBy: [{ timestamp: "asc" }, { receiptId: "asc" }], skip: page * PAGE, take: PAGE });
    const refs = rows.map((r) => r.invoiceRef.toLowerCase());
    const [localOf, sellers] = await Promise.all([loadLocalAmounts(rows), db.saleSeller.findMany({ where: { merchantWallet: v.signer, saleRef: { in: refs } }, select: { saleRef: true, seller: true } })]);
    const sellerOf = new Map(sellers.map((s) => [s.saleRef, s.seller]));
    return res.json({
      rows: rows.map((r) => ({ at: r.timestamp, amountUSD: baseUnitsToUSD(r.amount), local: localOf(r) ?? null, seller: sellerOf.get(r.invoiceRef.toLowerCase()) ?? null, customer: r.payer, status: r.tier === 0 ? "crypto" : "confirmed", receipt: r.receiptId, txHash: r.txHash, ref: r.invoiceRef, record: null })),
      more: rows.length === PAGE,
    });
  }
  if (p?.kind !== "saved") return bad(res, 400, "bad request");
  const sales = await db.quickSale.findMany({ where: { merchantWallet: v.signer }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], skip: page * PAGE, take: PAGE });
  // A sale the customer scanned after all is in the other list.
  const fromQr = sales.filter((s) => s.id.length === 64).map((s) => `0x${s.id}`);
  const done = new Set((fromQr.length ? await db.payment.findMany({ where: { merchantWallet: v.signer, invoiceRef: { in: fromQr } }, select: { invoiceRef: true } }) : []).map((c) => c.invoiceRef));
  res.json({
    rows: sales
      .filter((s) => !done.has(`0x${s.id}`))
      .map((s) => ({ at: s.createdAt, amountUSD: baseUnitsToUSD(s.amount), local: s.localCurrency && s.localAmount !== null ? { currency: s.localCurrency, amount: s.localAmount } : null, seller: s.seller, customer: null, status: s.cancelledAt ? "removed" : s.confirmedAt ? "confirmed" : "saved", receipt: null, txHash: s.ledgerTx, ref: ledgerRef(s.id), record: s.proof })),
    more: sales.length === PAGE,
  });
});
