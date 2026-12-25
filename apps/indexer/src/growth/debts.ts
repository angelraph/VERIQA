import type { Debt, DebtPayment } from "@prisma/client";
import { baseUnitsToUSD } from "../trust/deriveInputs";
import type { LocalAmount } from "./saleLocal";

export const cents = (n: number) => Math.round(n * 100) / 100;

type Owed = Pick<Debt, "amount" | "localCurrency" | "localAmount" | "paid" | "settledAt" | "cancelledAt" | "rebate" | "rebatedAt">;

/// What was typed. Null for debts written before that was kept.
export function debtLocal(d: Pick<Debt, "localCurrency" | "localAmount">): LocalAmount | null {
  return d.localCurrency && d.localAmount !== null ? { currency: d.localCurrency, amount: d.localAmount } : null;
}

/// Total, paid and left, in the currency the debt was written in (dollars for
/// the older ones).
export function debtBalance(d: Owed) {
  const local = debtLocal(d);
  const total = cents(local?.amount ?? baseUnitsToUSD(d.amount));
  // Debts marked paid before part payments existed have no payment rows.
  const paid = d.settledAt ? cents(total - (d.rebatedAt ? d.rebate ?? 0 : 0)) : Math.min(total, cents(d.paid));
  const balance = d.settledAt || d.cancelledAt ? 0 : cents(total - paid);
  return { currency: local?.currency ?? "USD", total, paid, balance };
}

/// The discount for paying on time: still on offer, given, or missed.
export function rebateOf(d: Pick<Debt, "rebate" | "rebatedAt" | "dueAt" | "settledAt" | "cancelledAt">, now = new Date()) {
  if (!d.rebate) return null;
  const open = !d.settledAt && !d.cancelledAt && d.dueAt !== null && now <= d.dueAt;
  return { amount: d.rebate, state: d.rebatedAt ? ("given" as const) : open ? ("open" as const) : ("missed" as const) };
}

/// The payment that finishes the debt right now, with the discount if it is
/// still on time.
export function toClear(d: Owed & Pick<Debt, "dueAt">, now = new Date()): number {
  const { balance } = debtBalance(d);
  const r = rebateOf(d, now);
  return r?.state === "open" ? cents(balance - r.amount) : balance;
}

/// What is still owed, shaped like a sale so it can go through typedTotals.
export function openPart(d: Owed): { amount: string; local: LocalAmount | null } {
  const b = debtBalance(d);
  const units = b.total > 0 ? Math.round((Number(d.amount) * b.balance) / b.total) : 0;
  return { amount: String(units), local: debtLocal(d) && { currency: b.currency, amount: b.balance } };
}

export type DebtRow = Debt & { payments?: DebtPayment[] };

export const isWaiting = (p: DebtPayment) => !p.confirmedAt && !p.refusedAt;

/// Money the payer says it sent that the receiver hasn't confirmed yet. It
/// doesn't lower the balance until they do.
export const waitingTotal = (d: DebtRow) => cents((d.payments ?? []).filter(isWaiting).reduce((s, p) => s + p.amount, 0));

export function debtView(d: DebtRow) {
  return {
    id: d.id,
    merchant: d.merchantWallet,
    direction: d.direction === "supplier" ? ("supplier" as const) : ("customer" as const),
    customerLabel: d.customerLabel,
    customerWallet: d.customerWallet,
    amountUSD: baseUnitsToUSD(d.amount),
    local: debtLocal(d),
    ...debtBalance(d),
    balanceUSD: baseUnitsToUSD(openPart(d).amount),
    rebate: rebateOf(d),
    payNow: toClear(d),
    waiting: d.settledAt || d.cancelledAt ? 0 : waitingTotal(d),
    payments: (d.payments ?? []).map((p) => ({
      id: p.id,
      amount: p.amount,
      at: p.createdAt,
      confirmedAt: p.confirmedAt,
      state: p.confirmedAt ? ("confirmed" as const) : p.refusedAt ? ("refused" as const) : ("waiting" as const),
    })),
    note: d.note,
    createdAt: d.createdAt,
    confirmedAt: d.confirmedAt,
    settledAt: d.settledAt,
    dueAt: d.dueAt,
    disputedAt: d.customerWallet ? null : d.disputedAt,
    cancelAskedBy: !d.cancelAskedBy || d.cancelledAt ? null : d.cancelAskedBy === d.merchantWallet ? "shop" : "customer",
    cancelledAt: d.cancelledAt,
  };
}
