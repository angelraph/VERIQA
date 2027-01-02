"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { fetchFx } from "./api";

export const CURRENCIES: { code: string; label: string; symbol: string }[] = [
  { code: "USD", label: "US dollar", symbol: "$" },
  { code: "NGN", label: "Nigerian naira", symbol: "₦" },
  { code: "AOA", label: "Angolan kwanza", symbol: "Kz" },
  { code: "GHS", label: "Ghanaian cedi", symbol: "GH₵" },
  { code: "KES", label: "Kenyan shilling", symbol: "KSh" },
  { code: "ZAR", label: "South African rand", symbol: "R" },
  { code: "UGX", label: "Ugandan shilling", symbol: "USh" },
  { code: "TZS", label: "Tanzanian shilling", symbol: "TSh" },
  { code: "XOF", label: "CFA franc (BCEAO)", symbol: "CFA" },
  { code: "XAF", label: "CFA franc (BEAC)", symbol: "FCFA" },
  { code: "EGP", label: "Egyptian pound", symbol: "E£" },
  { code: "INR", label: "Indian rupee", symbol: "₹" },
  { code: "PKR", label: "Pakistani rupee", symbol: "Rs" },
  { code: "PHP", label: "Philippine peso", symbol: "₱" },
  { code: "IDR", label: "Indonesian rupiah", symbol: "Rp" },
  { code: "BRL", label: "Brazilian real", symbol: "R$" },
  { code: "EUR", label: "Euro", symbol: "€" },
  { code: "GBP", label: "British pound", symbol: "£" },
];

const KEY = "veriga.currency";

// One setting for the whole app, so changing it in one place changes every
// amount on screen. Read from storage once, then kept in memory, so another
// open tab can't switch the currency while someone is typing a sale.
let chosen: string | null | undefined;
const listeners = new Set<() => void>();
const known = (c: string | null | undefined) => (c && CURRENCIES.some((x) => x.code === c) ? c : null);

function readChosen(): string | null {
  if (chosen === undefined) {
    try {
      chosen = known(localStorage.getItem(KEY));
    } catch {
      chosen = null;
    }
  }
  return chosen ?? null;
}

function setCurrency(c: string) {
  if (!known(c)) return;
  chosen = c;
  try {
    localStorage.setItem(KEY, c);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

/// Start with the currency the shop picked when it opened, unless this phone
/// already has its own choice (a restored shop or a cashier's phone has none).
export function useDefaultCurrency(code: string | undefined) {
  useEffect(() => {
    if (code && !readChosen()) setCurrency(code);
  }, [code]);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useCurrency(): [string, (c: string) => void] {
  const cur = useSyncExternalStore(subscribe, () => readChosen() ?? "USD", () => "USD");
  return [cur, setCurrency];
}

export function useFx() {
  return useQuery({
    queryKey: ["fx"],
    queryFn: fetchFx,
    staleTime: 10 * 60_000,
    retry: 5,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 10_000),
    // A cold start or a flaky rate source can answer with USD only. Keep
    // trying in the background instead of leaving a shop stuck mid-sale.
    refetchInterval: (query) => {
      const rates = query.state.data?.rates;
      return rates && Object.keys(rates).length > 1 ? false : 5_000;
    },
  });
}

export function symbolFor(code: string): string {
  return CURRENCIES.find((c) => c.code === code)?.symbol ?? code;
}

/// In Angola a comma means a decimal, so "Kz1,500" would read as one and a half.
/// Kwanza is written the way it is there: Kz 1500, Kz 15 000, Kz 950,50.
function local(n: number, code: string, decimals: number): string {
  const kz = code === "AOA";
  return `${symbolFor(code)}${kz ? "\u00a0" : ""}${n.toLocaleString(kz ? "pt-PT" : "en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

/// Groups the digits while they are being typed, so a big amount is easy to check.
export function groupTyped(entry: string, code: string): string {
  const kz = code === "AOA";
  const [whole, cents] = entry.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, kz ? "\u00a0" : ",");
  return cents === undefined ? grouped : `${grouped}${kz ? "," : "."}${cents}`;
}

export function formatUSD(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatLocal(n: number, code: string): string {
  const decimals = n >= 1000 ? 0 : 2;
  return local(n, code, decimals);
}

/// An amount exactly as it was typed, kobo and cents included.
export function formatTyped({ currency, amount }: { currency: string; amount: number }): string {
  if (currency === "USD") return formatUSD(amount);
  const decimals = Number.isInteger(amount) ? 0 : 2;
  return local(amount, currency, decimals);
}

/// USD amount -> "₦15,400 ($10.00)" when a local currency is chosen.
export function useMoney() {
  const [currency, setCurrency] = useCurrency();
  const fx = useFx();
  const rate = fx.data?.rates?.[currency] ?? (currency === "USD" ? 1 : undefined);
  const fmt = (usd: number) => {
    if (currency === "USD" || !rate) return formatUSD(usd);
    return `${formatLocal(usd * rate, currency)} (${formatUSD(usd)})`;
  };
  /// The amount in the chosen currency only, for the shop's own screens.
  const show = (usd: number) => (currency === "USD" || !rate ? formatUSD(usd) : formatLocal(usd * rate, currency));
  /// One sale in the chosen currency: exactly what was typed when that was
  /// saved, otherwise converted at today's rate. Add these up, then `label`.
  const of = (s: { amountUSD: number; local?: { currency: string; amount: number } | null }) => {
    if (currency === "USD" || !rate) return s.amountUSD;
    return s.local?.currency === currency ? s.local.amount : s.amountUSD * rate;
  };
  const label = (n: number) => (currency === "USD" || !rate ? formatUSD(n) : formatLocal(n, currency));
  /// A server total in the chosen currency: amounts typed in it count exactly,
  /// the rest of the dollars are converted.
  const totalOf = (usd: number, typed?: Record<string, { amount: number; usd: number }>) => {
    if (currency === "USD" || !rate) return usd;
    const t = typed?.[currency];
    if (!t) return usd * rate;
    // The server rounds dollars to the cent. Less than that left over is only
    // rounding, and would show as ₦7 that nobody paid.
    const rest = usd - t.usd;
    return t.amount + (rest >= 0.01 ? rest * rate : 0);
  };
  const total = (...args: Parameters<typeof totalOf>) => label(totalOf(...args));
  const toUSD = (local: number) => (rate ? local / rate : undefined);
  return { currency, setCurrency, rate, rateReady: Boolean(rate), fmt, show, of, label, total, totalOf, toUSD, fxUpdatedAt: fx.data?.updatedAt ?? null };
}

export function shorten(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
