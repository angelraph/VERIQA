import { db } from "../db";
import { logError } from "../log";
import { getRates } from "../routes/fx";

/// What the shop typed in its own money, e.g. ₦100,000. The signed, on-chain
/// amount is always in dollars; this is kept beside it so the sale still reads
/// ₦100,000 after the exchange rate moves.
export interface LocalAmount {
  currency: string;
  amount: number;
}

/// The typed amount isn't covered by the signatures and reaches us from the
/// customer's phone, so it only counts when it agrees with the signed dollars.
/// The gap allows for a phone using a slightly older rate.
const MAX_GAP = 0.03;

export function checkLocalAmount(raw: unknown, units: bigint, rates: Record<string, number>): LocalAmount | null {
  if (!raw || typeof raw !== "object") return null;
  const { currency, amount } = raw as Partial<LocalAmount>;
  if (typeof currency !== "string" || typeof amount !== "number") return null;
  if (currency === "USD" || !Object.prototype.hasOwnProperty.call(rates, currency)) return null;
  const rate = rates[currency];
  const usd = Number(units) / 1e6;
  if (!Number.isFinite(amount) || amount <= 0 || !(rate > 0) || !(usd > 0)) return null;
  if (Math.abs(amount / rate - usd) / usd > MAX_GAP) return null;
  return { currency, amount: Math.round(amount * 100) / 100 };
}

/// A debt stays in the currency it was written in, dollars included, so
/// ₦10,000 owed is still ₦10,000 (and $10 still $10) when it is paid.
export function checkDebtAmount(raw: unknown, units: bigint, rates: Record<string, number>): LocalAmount | null {
  const typed = raw as Partial<LocalAmount> | null | undefined;
  if (typed?.currency !== "USD") return checkLocalAmount(raw, units, rates);
  const usd = Number(units) / 1e6;
  return typeof typed.amount === "number" && Math.abs(typed.amount - usd) < 0.005 ? { currency: "USD", amount: Math.round(usd * 100) / 100 } : null;
}

const key = (merchant: string, saleRef: string) => `${merchant}:${saleRef}`.toLowerCase();

/// Never throws: a sale must go through even when this can't be saved.
export async function saveLocalAmount(merchant: string, saleRef: string, units: bigint, raw: unknown): Promise<LocalAmount | null> {
  if (!raw) return null;
  try {
    const local = checkLocalAmount(raw, units, (await getRates())?.rates ?? {});
    if (!local) return null;
    const id = key(merchant, saleRef);
    await db.saleLocal.upsert({ where: { id }, create: { id, ...local }, update: local });
    return local;
  } catch (e) {
    await logError("sale-local", e);
    return null;
  }
}

type Ref = { merchantWallet: string; invoiceRef: string };

/// Looks up typed amounts for a list of sales. Falls back to none, so screens
/// convert at today's rate instead of failing.
export async function loadLocalAmounts(sales: Ref[]): Promise<(s: Ref) => LocalAmount | null> {
  const ids = [...new Set(sales.map((s) => key(s.merchantWallet, s.invoiceRef)))];
  const rows = ids.length ? await db.saleLocal.findMany({ where: { id: { in: ids } } }).catch(() => []) : [];
  const by = new Map(rows.map((r) => [r.id, { currency: r.currency, amount: r.amount }]));
  return (s) => by.get(key(s.merchantWallet, s.invoiceRef)) ?? null;
}

/// "₦3,500", for sale alerts.
export function localLabel({ currency, amount }: LocalAmount): string {
  return new Intl.NumberFormat("en", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  }).format(amount);
}
