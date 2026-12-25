import { Router, type Response } from "express";
import { db } from "../db";
import { verifyAction } from "../growth/auth";
import { cents, debtBalance, debtView, isWaiting, toClear, waitingTotal, type DebtRow } from "../growth/debts";
import { decodeProfileURI } from "../growth/profile";
import { notifyMerchant } from "../growth/push";
import { checkDebtAmount, localLabel } from "../growth/saleLocal";
import { getRates } from "./fx";

/// Debt book, both ways: customers who owe the shop, and suppliers the shop
/// owes. Every change is signed by the phone that makes it, and the side that
/// receives money is the one that confirms it.
export const debtsRouter = Router();

const bad = (res: Response, status: number, error: string) => res.status(status).json({ error });
const MAX_UNITS = { customer: 5_000n * 1_000_000n, supplier: 50_000n * 1_000_000n };
const ID = /^[0-9a-f]{32}$/;
const DAY = 86_400_000;
const PAGE = 1000;
const CHANGED = "this debt just changed, check it and try again";
const withPayments = { payments: { orderBy: { createdAt: "asc" as const } } };

const load = (id: string): Promise<DebtRow | null> => db.debt.findUnique({ where: { id }, include: withPayments });
const money = (d: DebtRow, amount: number) => localLabel({ currency: debtBalance(d).currency, amount });
const readAmount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? cents(v) : 0);

/// Tells the shop's phones, and never holds up or fails the request.
const tell = (d: DebtRow, title: string, body: string) => notifyMerchant(d.merchantWallet, { title, body, url: "/dashboard/debts", tag: `debt-${d.id.slice(0, 12)}` });
const who = (d: DebtRow) => d.customerLabel || (d.direction === "supplier" ? "Your supplier" : "Your customer");

debtsRouter.post("/", async (req, res) => {
  const v = await verifyAction(req.body, "debt.create");
  if (!v.ok) return bad(res, 401, v.reason);
  if (!(await db.merchant.findUnique({ where: { wallet: v.signer }, select: { wallet: true } }))) return bad(res, 403, "only a registered shop can record a debt");
  const p = v.payload as Record<"id" | "amount" | "customerLabel" | "note" | "local" | "direction" | "dueAt" | "paidNow" | "rebate", unknown>;
  if (typeof p.id !== "string" || !ID.test(p.id)) return bad(res, 400, "bad id");
  if (p.direction !== undefined && p.direction !== "customer" && p.direction !== "supplier") return bad(res, 400, "bad direction");
  const direction = p.direction ?? "customer";
  let units: bigint;
  try {
    units = BigInt(String(p.amount));
  } catch {
    return bad(res, 400, "bad amount");
  }
  if (units <= 0n || units > MAX_UNITS[direction]) return bad(res, 400, `amount must be between $0 and ${direction === "supplier" ? "$50,000" : "$5,000"}`);
  let dueAt: Date | null = null;
  if (p.dueAt) {
    dueAt = new Date(String(p.dueAt));
    if (!(Math.abs(dueAt.getTime() - Date.now()) < 3 * 365 * DAY)) return bad(res, 400, "pick a due date within 3 years");
  }
  const existing = await load(p.id);
  if (existing) return existing.merchantWallet === v.signer ? res.json({ debt: debtView(existing) }) : bad(res, 409, "that id is taken, try again");
  const local = p.local ? checkDebtAmount(p.local, units, (await getRates())?.rates ?? {}) : null;
  const total = local?.amount ?? cents(Number(units) / 1e6);
  const rebate = readAmount(p.rebate);
  if (rebate < 0 || rebate >= total) return bad(res, 400, "the discount must be less than the total");
  if (rebate > 0 && (direction !== "customer" || !dueAt || dueAt.getTime() <= Date.now())) return bad(res, 400, "a discount needs a due date that hasn't passed");
  const paidNow = direction === "supplier" ? readAmount(p.paidNow) : 0;
  if (paidNow < 0 || paidNow > total) return bad(res, 400, "you can't have paid more than the total");
  await db.debt.create({
    data: {
      id: p.id,
      merchantWallet: v.signer,
      direction,
      amount: units.toString(),
      localCurrency: local?.currency,
      localAmount: local?.amount,
      customerLabel: typeof p.customerLabel === "string" ? p.customerLabel.trim().slice(0, 40) : "",
      note: typeof p.note === "string" ? p.note.trim().slice(0, 120) : "",
      merchantSig: req.body.signature,
      dueAt,
      rebate: rebate || null,
      // Money already handed over still waits for the supplier to say yes.
      ...(paidNow > 0 ? { payments: { create: { id: `first:${p.id}`, amount: paidNow, recordedBy: v.signer } } } : {}),
    },
  });
  res.json({ debt: debtView((await load(p.id))!) });
});

/// The shop's own book. Signed, because names and amounts are private. Phones
/// on an older version of the app don't know about suppliers, so they only get
/// them when they ask.
debtsRouter.post("/list", async (req, res) => {
  const v = await verifyAction(req.body, "debt.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { all?: unknown; page?: unknown } | null;
  const all = p?.all === true;
  const page = Number.isInteger(p?.page) && Number(p?.page) > 0 ? Math.min(Number(p?.page), 1000) : 0;
  const debts = await db.debt.findMany({ where: { merchantWallet: v.signer, ...(all ? {} : { direction: "customer" }) }, include: withPayments, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: page * PAGE, take: PAGE });
  res.json({ debts: debts.map(debtView), more: debts.length === PAGE });
});

/// Every record this phone confirmed, at any shop, as the customer or the
/// supplier. The shop's own name for them is left out.
debtsRouter.post("/mine", async (req, res) => {
  const v = await verifyAction(req.body, "mine.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const debts = await db.debt.findMany({ where: { customerWallet: v.signer }, include: withPayments, orderBy: { createdAt: "desc" }, take: 500 });
  const shops = await db.merchant.findMany({ where: { wallet: { in: [...new Set(debts.map((d) => d.merchantWallet))] } }, select: { wallet: true, profileURI: true, qieName: true } });
  const names = new Map(shops.map((m) => [m.wallet, m.qieName ?? decodeProfileURI(m.profileURI).name]));
  res.json({ debts: debts.map((d) => ({ debt: { ...debtView(d), customerLabel: undefined }, shop: names.get(d.merchantWallet) ?? "Shop" })) });
});

/// What the other side sees from the shop's link: enough to confirm, nothing else.
debtsRouter.get("/:id", async (req, res) => {
  if (!ID.test(req.params.id)) return bad(res, 400, "bad id");
  const d = await load(req.params.id);
  if (!d) return bad(res, 404, "not found");
  const m = await db.merchant.findUnique({ where: { wallet: d.merchantWallet }, select: { profileURI: true, qieName: true } });
  res.json({ debt: { ...debtView(d), customerLabel: undefined }, shop: m?.qieName ?? decodeProfileURI(m?.profileURI).name });
});

/// The other side agrees with the record. A supplier also confirms the payments
/// it was shown (payIds), so nothing it didn't see is ever counted.
debtsRouter.post("/:id/confirm", async (req, res) => {
  const v = await verifyAction(req.body, "debt.confirm");
  if (!v.ok) return bad(res, 401, v.reason);
  const d = await load(req.params.id);
  const p = v.payload as { id?: unknown; payIds?: unknown };
  if (!d || p.id !== d.id) return bad(res, 404, "not found");
  if (d.merchantWallet.toLowerCase() === v.signer.toLowerCase()) return bad(res, 400, `the ${d.direction} confirms this on their own phone`);
  if (d.cancelledAt) return bad(res, 409, "this debt was cancelled");
  if (d.customerWallet && d.customerWallet !== v.signer) return bad(res, 409, "another phone already confirmed this");
  if (d.customerWallet) return res.json({ debt: debtView(d) });

  const seen = d.direction === "supplier" && Array.isArray(p.payIds) ? (d.payments ?? []).filter((x) => isWaiting(x) && (p.payIds as unknown[]).includes(x.id)) : [];
  const { total, balance } = debtBalance(d);
  const sum = cents(seen.reduce((s, x) => s + x.amount, 0));
  if (sum > balance) return bad(res, 409, CHANGED);
  const paid = cents(d.paid + sum);
  const now = new Date();
  const done = await atomically(async (tx) => {
    // Only the first phone gets it, even when two confirm at the same moment.
    const won = await tx.debt.updateMany({
      where: { id: d.id, customerWallet: null, cancelledAt: null, paid: d.paid },
      data: { customerWallet: v.signer, customerSig: req.body.signature, confirmedAt: now, paid, ...(paid >= total ? { settledAt: d.settledAt ?? now } : {}) },
    });
    const taken = await tx.debtPayment.updateMany({ where: { id: { in: seen.map((x) => x.id) }, confirmedAt: null, refusedAt: null }, data: { confirmedAt: now } });
    return won.count === 1 && taken.count === seen.length;
  });
  if (!done) return bad(res, 409, "this debt just changed, open the link again");
  await tell(d, `${who(d)} confirmed the record`, `You both agree on ${money(d, total)}.`);
  res.json({ debt: debtView((await load(d.id))!) });
});

/// "That's not right." Anyone holding the link can say so until it is confirmed.
/// Nothing changes except that the shop is told.
debtsRouter.post("/:id/dispute", async (req, res) => {
  const v = await verifyAction(req.body, "debt.dispute");
  if (!v.ok) return bad(res, 401, v.reason);
  const d = await load(req.params.id);
  if (!d || (v.payload as { id?: string }).id !== d.id) return bad(res, 404, "not found");
  if (d.merchantWallet === v.signer) return bad(res, 400, `the ${d.direction} answers this on their own phone`);
  if (d.customerWallet || d.settledAt || d.cancelledAt) return bad(res, 409, "this debt is already confirmed or closed");
  const first = await db.debt.updateMany({ where: { id: d.id, disputedAt: null, customerWallet: null }, data: { disputedAt: new Date() } });
  if (first.count) await tell(d, `${who(d)} says a record isn't right`, `Check ${money(d, debtBalance(d).total)} with them, then cancel it and write it again.`);
  res.json({ debt: debtView((await load(d.id))!) });
});

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

/// Runs the steps together. If any step finds the record already changed, none
/// of them are kept.
async function atomically(steps: (tx: Tx) => Promise<boolean>): Promise<boolean> {
  const undo = new Error("undo");
  try {
    await db.$transaction(async (tx) => {
      if (!(await steps(tx))) throw undo;
    });
    return true;
  } catch (e) {
    // P2002: the same payment sent twice at once, and the other copy was saved.
    if (e === undo || (e as { code?: string }).code === "P2002") return false;
    throw e;
  }
}

/// Counts money as received and moves the balance in the same step, so two
/// phones can't both take the last part of it.
function receive(d: DebtRow, amount: number, save: (tx: Tx, now: Date) => Promise<boolean>) {
  const paid = cents(d.paid + amount);
  const now = new Date();
  const clears = amount >= toClear(d, now);
  // Finished with less than the full balance: the on-time discount covered the rest.
  const discounted = clears && amount < debtBalance(d).balance;
  return atomically(async (tx) => {
    const moved = await tx.debt.updateMany({
      where: { id: d.id, paid: d.paid, settledAt: null, cancelledAt: null },
      data: { paid, ...(clears ? { settledAt: now } : {}), ...(discounted ? { rebatedAt: now } : {}) },
    });
    return moved.count === 1 && (await save(tx, now));
  });
}

const addReceived = (d: DebtRow, id: string, amount: number, by: string) =>
  receive(d, amount, async (tx, now) => Boolean(await tx.debtPayment.create({ data: { id, debtId: d.id, amount, recordedBy: by, confirmedAt: now } })));

/// Records money that changed hands, all of it or a part. When the receiver
/// records it, it counts at once. When a shop says it paid a supplier, it waits
/// for the supplier to confirm.
debtsRouter.post("/:id/pay", async (req, res) => {
  const v = await verifyAction(req.body, "debt.pay");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { id?: unknown; payId?: unknown; amount?: unknown };
  const d = await load(req.params.id);
  if (!d || p.id !== d.id) return bad(res, 404, "not found");
  const isShop = d.merchantWallet === v.signer;
  const isSupplier = d.direction === "supplier" && d.customerWallet === v.signer;
  if (!isShop && !isSupplier) return bad(res, 403, d.direction === "supplier" ? "only the shop or the supplier can record a payment" : "only the shop can record a payment");
  if (typeof p.payId !== "string" || !ID.test(p.payId)) return bad(res, 400, "bad id");
  if (d.payments?.some((x) => x.id === p.payId)) return res.json({ debt: debtView(d) }); // a retry
  if (d.cancelledAt) return bad(res, 409, "this debt was cancelled");
  const { balance } = debtBalance(d);
  if (balance <= 0) return bad(res, 409, "this debt is already paid");
  const amount = readAmount(p.amount);
  if (amount <= 0) return bad(res, 400, "type the amount paid");

  if (isShop && d.direction === "supplier") {
    if (amount > cents(balance - waitingTotal(d))) return bad(res, 400, "that is more than what is left to pay");
    await atomically(async (tx) => Boolean(await tx.debtPayment.create({ data: { id: p.payId as string, debtId: d.id, amount, recordedBy: v.signer } })));
  } else {
    const most = toClear(d);
    if (amount > most) return bad(res, 400, most < balance ? `with the discount, only ${money(d, most)} is left to pay` : "that is more than what is left to pay");
    await addReceived(d, p.payId, amount, v.signer);
  }
  const after = (await load(d.id))!;
  if (!after.payments?.some((x) => x.id === p.payId)) return bad(res, 409, CHANGED);
  if (isSupplier) await tell(d, `${who(d)} received ${money(d, amount)}`, `${money(d, debtBalance(after).balance)} is left to pay.`);
  res.json({ debt: debtView(after) });
});

/// The supplier got the money the shop said it paid.
debtsRouter.post("/:id/received", async (req, res) => {
  const v = await verifyAction(req.body, "debt.received");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { id?: unknown; payId?: unknown };
  const d = await load(req.params.id);
  const pay = d?.payments?.find((x) => x.id === p.payId);
  if (!d || p.id !== d.id || !pay) return bad(res, 404, "not found");
  if (d.direction !== "supplier" || d.customerWallet !== v.signer) return bad(res, 403, "only the person who was paid can confirm this");
  if (pay.confirmedAt) return res.json({ debt: debtView(d) }); // a retry
  if (pay.refusedAt || d.cancelledAt || d.settledAt) return bad(res, 409, CHANGED);
  if (pay.amount > debtBalance(d).balance) return bad(res, 409, "that is more than what is left to pay");
  const ok = await receive(d, pay.amount, async (tx, now) => (await tx.debtPayment.updateMany({ where: { id: pay.id, confirmedAt: null, refusedAt: null }, data: { confirmedAt: now } })).count === 1);
  const after = (await load(d.id))!;
  if (!ok && !after.payments?.some((x) => x.id === pay.id && x.confirmedAt)) return bad(res, 409, CHANGED);
  if (ok) await tell(d, `${who(d)} confirmed ${money(d, pay.amount)}`, after.settledAt ? "You have paid them in full." : `${money(d, debtBalance(after).balance)} is left to pay.`);
  res.json({ debt: debtView(after) });
});

/// The supplier says the money never came, or the shop takes back a mistake.
/// Only while it is still waiting.
debtsRouter.post("/:id/refuse", async (req, res) => {
  const v = await verifyAction(req.body, "debt.refuse");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { id?: unknown; payId?: unknown };
  const d = await load(req.params.id);
  const pay = d?.payments?.find((x) => x.id === p.payId);
  if (!d || p.id !== d.id || !pay) return bad(res, 404, "not found");
  if (v.signer !== d.merchantWallet && v.signer !== d.customerWallet) return bad(res, 403, "only the shop or the supplier can do this");
  if (!pay.refusedAt) {
    const done = await db.debtPayment.updateMany({ where: { id: pay.id, confirmedAt: null, refusedAt: null }, data: { refusedAt: new Date() } });
    if (!done.count) return bad(res, 409, "this payment is already confirmed");
    if (v.signer !== d.merchantWallet) await tell(d, `${who(d)} hasn't received ${money(d, pay.amount)}`, "They said this payment didn't reach them. Check with them.");
  }
  res.json({ debt: debtView((await load(d.id))!) });
});

/// Marks whatever is left as paid. Phones still running an older version of
/// the app send this.
debtsRouter.post("/:id/settle", async (req, res) => {
  const v = await verifyAction(req.body, "debt.settle");
  if (!v.ok) return bad(res, 401, v.reason);
  const d = await load(req.params.id);
  if (!d || (v.payload as { id?: string }).id !== d.id) return bad(res, 404, "not found");
  if (d.merchantWallet !== v.signer || d.direction !== "customer") return bad(res, 403, "only the person being paid can mark this paid");
  if (d.cancelledAt) return bad(res, 409, "this debt was cancelled");
  if (!d.settledAt) await addReceived(d, `settle:${d.id}`, toClear(d), v.signer);
  const after = (await load(d.id))!;
  if (!after.settledAt) return bad(res, 409, CHANGED);
  res.json({ debt: debtView(after) });
});

/// Cancelling a mistake. Until the other side confirms, the shop can do it
/// alone. After that the first side asks and the other side agrees. The record
/// stays in the history.
debtsRouter.post("/:id/cancel", async (req, res) => {
  const v = await verifyAction(req.body, "debt.cancel");
  if (!v.ok) return bad(res, 401, v.reason);
  const d = await load(req.params.id);
  if (!d || (v.payload as { id?: string }).id !== d.id) return bad(res, 404, "not found");
  if (v.signer !== d.merchantWallet && v.signer !== d.customerWallet) return bad(res, 403, `only the shop or the ${d.direction} can cancel this`);
  if (d.settledAt) return bad(res, 409, "this debt is already paid");
  if (!d.cancelledAt) {
    const agreed = !d.customerWallet || (d.cancelAskedBy !== null && d.cancelAskedBy !== v.signer);
    // The other side may confirm, or ask too, at this very moment.
    const done = await db.debt.updateMany({
      where: { id: d.id, settledAt: null, customerWallet: d.customerWallet, cancelAskedBy: d.cancelAskedBy },
      data: agreed ? { cancelledAt: new Date() } : { cancelAskedBy: v.signer },
    });
    if (!done.count) return bad(res, 409, CHANGED);
    if (v.signer !== d.merchantWallet) await tell(d, agreed ? `${who(d)} agreed to cancel` : `${who(d)} wants to cancel a debt`, `${money(d, debtBalance(d).total)}. Open your debt book to see it.`);
  }
  res.json({ debt: debtView((await load(d.id))!) });
});
