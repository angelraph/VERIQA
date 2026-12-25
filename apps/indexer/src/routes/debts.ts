import { Router, type Response } from "express";
import { db } from "../db";
import { verifyAction } from "../growth/auth";
import { cents, debtBalance, debtView, type DebtRow } from "../growth/debts";
import { decodeProfileURI } from "../growth/profile";
import { checkDebtAmount } from "../growth/saleLocal";
import { getRates } from "./fx";

/// Debt book: who owes the shop, what they have paid and what is left. Every
/// change is signed by the phone that makes it.
export const debtsRouter = Router();

const bad = (res: Response, status: number, error: string) => res.status(status).json({ error });
const MAX_DEBT_UNITS = 5_000n * 1_000_000n; // same ceiling as a cash sale
const ID = /^[0-9a-f]{32}$/;
const withPayments = { payments: { orderBy: { createdAt: "asc" as const } } };

const load = (id: string): Promise<DebtRow | null> => db.debt.findUnique({ where: { id }, include: withPayments });

debtsRouter.post("/", async (req, res) => {
  const v = await verifyAction(req.body, "debt.create");
  if (!v.ok) return bad(res, 401, v.reason);
  if (!(await db.merchant.findUnique({ where: { wallet: v.signer }, select: { wallet: true } }))) return bad(res, 403, "only a registered shop can record a debt");
  const p = v.payload as { id?: unknown; amount?: unknown; customerLabel?: unknown; note?: unknown; local?: unknown };
  if (typeof p.id !== "string" || !ID.test(p.id)) return bad(res, 400, "bad id");
  let units: bigint;
  try {
    units = BigInt(String(p.amount));
  } catch {
    return bad(res, 400, "bad amount");
  }
  if (units <= 0n || units > MAX_DEBT_UNITS) return bad(res, 400, "amount must be between $0 and $5,000");
  const existing = await load(p.id);
  if (existing) return existing.merchantWallet === v.signer ? res.json({ debt: debtView(existing) }) : bad(res, 409, "that id is taken, try again");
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
debtsRouter.post("/list", async (req, res) => {
  const v = await verifyAction(req.body, "debt.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const debts = await db.debt.findMany({ where: { merchantWallet: v.signer }, include: withPayments, orderBy: { createdAt: "desc" }, take: 300 });
  res.json({ debts: debts.map(debtView) });
});

/// What the customer sees from the shop's link: enough to confirm, nothing else.
debtsRouter.get("/:id", async (req, res) => {
  if (!ID.test(req.params.id)) return bad(res, 400, "bad id");
  const d = await load(req.params.id);
  if (!d) return bad(res, 404, "not found");
  const m = await db.merchant.findUnique({ where: { wallet: d.merchantWallet }, select: { profileURI: true, qieName: true } });
  res.json({ debt: { ...debtView(d), customerLabel: undefined }, shop: m?.qieName ?? decodeProfileURI(m?.profileURI).name });
});

debtsRouter.post("/:id/confirm", async (req, res) => {
  const v = await verifyAction(req.body, "debt.confirm");
  if (!v.ok) return bad(res, 401, v.reason);
  const d = await load(req.params.id);
  if (!d || (v.payload as { id?: string }).id !== d.id) return bad(res, 404, "not found");
  if (d.merchantWallet.toLowerCase() === v.signer.toLowerCase()) return bad(res, 400, "the customer confirms this on their own phone");
  if (d.cancelledAt) return bad(res, 409, "this debt was cancelled");
  if (d.customerWallet && d.customerWallet !== v.signer) return bad(res, 409, "another phone already confirmed this");
  if (!d.customerWallet) {
    // Only the first phone gets it, even when two confirm at the same moment.
    const won = await db.debt.updateMany({
      where: { id: d.id, customerWallet: null, cancelledAt: null },
      data: { customerWallet: v.signer, customerSig: req.body.signature, confirmedAt: new Date() },
    });
    if (!won.count) return bad(res, 409, "this debt just changed, open the link again");
  }
  res.json({ debt: debtView((await load(d.id))!) });
});

/// Saves a payment and moves the balance together, or does neither. The update
/// only goes through if nothing else changed the debt in between, so two
/// phones can't both take the last part of a balance.
async function recordPayment(d: DebtRow, payId: string, amount: number, by: string): Promise<"ok" | "changed"> {
  const paid = cents(d.paid + amount);
  const now = new Date();
  try {
    return await db.$transaction(async (tx) => {
      const moved = await tx.debt.updateMany({
        where: { id: d.id, paid: d.paid, settledAt: null, cancelledAt: null },
        data: { paid, ...(paid >= debtBalance(d).total ? { settledAt: now } : {}) },
      });
      if (!moved.count) return "changed" as const;
      await tx.debtPayment.create({ data: { id: payId, debtId: d.id, amount, recordedBy: by, confirmedAt: now } });
      return "ok" as const;
    });
  } catch (e) {
    // The same payment sent twice at once: the other copy was saved.
    if ((e as { code?: string }).code === "P2002") return "changed";
    throw e;
  }
}

/// The shop received money: all of it or a part. The shop is the one paid, so
/// its word is enough.
debtsRouter.post("/:id/pay", async (req, res) => {
  const v = await verifyAction(req.body, "debt.pay");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { id?: unknown; payId?: unknown; amount?: unknown };
  const d = await load(req.params.id);
  if (!d || p.id !== d.id) return bad(res, 404, "not found");
  if (d.merchantWallet !== v.signer) return bad(res, 403, "only the shop can record a payment");
  if (typeof p.payId !== "string" || !ID.test(p.payId)) return bad(res, 400, "bad id");
  if (d.payments?.some((x) => x.id === p.payId)) return res.json({ debt: debtView(d) }); // a retry
  if (d.cancelledAt) return bad(res, 409, "this debt was cancelled");
  const { balance } = debtBalance(d);
  if (balance <= 0) return bad(res, 409, "this debt is already paid");
  const amount = typeof p.amount === "number" && Number.isFinite(p.amount) ? cents(p.amount) : 0;
  if (amount <= 0) return bad(res, 400, "type the amount paid");
  if (amount > balance) return bad(res, 400, "that is more than what is left to pay");
  const result = await recordPayment(d, p.payId, amount, v.signer);
  const after = (await load(d.id))!;
  if (result === "changed" && !after.payments?.some((x) => x.id === p.payId)) return bad(res, 409, "this debt just changed, check the balance and try again");
  res.json({ debt: debtView(after) });
});

/// Marks whatever is left as paid. Phones still running an older version of
/// the app send this.
debtsRouter.post("/:id/settle", async (req, res) => {
  const v = await verifyAction(req.body, "debt.settle");
  if (!v.ok) return bad(res, 401, v.reason);
  const d = await load(req.params.id);
  if (!d || (v.payload as { id?: string }).id !== d.id) return bad(res, 404, "not found");
  if (d.merchantWallet !== v.signer) return bad(res, 403, "only the shop can mark this paid");
  if (d.cancelledAt) return bad(res, 409, "this debt was cancelled");
  if (!d.settledAt) await recordPayment(d, `settle:${d.id}`, debtBalance(d).balance, v.signer);
  const after = (await load(d.id))!;
  if (!after.settledAt) return bad(res, 409, "this debt just changed, check the balance and try again");
  res.json({ debt: debtView(after) });
});

/// Cancelling a mistake. Until the customer confirms, the shop can do it alone.
/// After that the first side asks and the other side agrees. The record stays.
debtsRouter.post("/:id/cancel", async (req, res) => {
  const v = await verifyAction(req.body, "debt.cancel");
  if (!v.ok) return bad(res, 401, v.reason);
  const d = await load(req.params.id);
  if (!d || (v.payload as { id?: string }).id !== d.id) return bad(res, 404, "not found");
  if (v.signer !== d.merchantWallet && v.signer !== d.customerWallet) return bad(res, 403, "only the shop or the customer can cancel this");
  if (d.settledAt) return bad(res, 409, "this debt is already paid");
  if (!d.cancelledAt) {
    const agreed = !d.customerWallet || (d.cancelAskedBy !== null && d.cancelAskedBy !== v.signer);
    // The customer may confirm, or the other side ask, at this very moment.
    const done = await db.debt.updateMany({
      where: { id: d.id, settledAt: null, customerWallet: d.customerWallet, cancelAskedBy: d.cancelAskedBy },
      data: agreed ? { cancelledAt: new Date() } : { cancelAskedBy: v.signer },
    });
    if (!done.count) return bad(res, 409, "this debt just changed, check it and try again");
  }
  res.json({ debt: debtView((await load(d.id))!) });
});
