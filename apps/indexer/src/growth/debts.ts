import type { Debt, DebtPayment } from "@prisma/client";
import { baseUnitsToUSD } from "../trust/deriveInputs";
import type { LocalAmount } from "./saleLocal";

export const cents = (n: number) => Math.round(n * 100) / 100;

type Owed = Pick<Debt, "amount" | "localCurrency" | "localAmount" | "paid" | "settledAt" | "cancelledAt">;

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
  const paid = d.settledAt ? total : Math.min(total, cents(d.paid));
  const balance = d.settledAt || d.cancelledAt ? 0 : cents(total - paid);
  return { currency: local?.currency ?? "USD", total, paid, balance };
}

/// What is still owed, shaped like a sale so it can go through typedTotals.
export function openPart(d: Owed): { amount: string; local: LocalAmount | null } {
  const b = debtBalance(d);
  const units = b.total > 0 ? Math.round((Number(d.amount) * b.balance) / b.total) : 0;
  return { amount: String(units), local: debtLocal(d) && { currency: b.currency, amount: b.balance } };
}

export type DebtRow = Debt & { payments?: DebtPayment[] };

export function debtView(d: DebtRow) {
  return {
    id: d.id,
    merchant: d.merchantWallet,
    customerLabel: d.customerLabel,
    customerWallet: d.customerWallet,
    amountUSD: baseUnitsToUSD(d.amount),
    local: debtLocal(d),
    ...debtBalance(d),
    balanceUSD: baseUnitsToUSD(openPart(d).amount),
    payments: (d.payments ?? []).map((p) => ({ id: p.id, amount: p.amount, at: p.createdAt, confirmedAt: p.confirmedAt })),
    note: d.note,
    createdAt: d.createdAt,
    confirmedAt: d.confirmedAt,
    settledAt: d.settledAt,
    cancelAskedBy: !d.cancelAskedBy || d.cancelledAt ? null : d.cancelAskedBy === d.merchantWallet ? "shop" : "customer",
    cancelledAt: d.cancelledAt,
  };
}
