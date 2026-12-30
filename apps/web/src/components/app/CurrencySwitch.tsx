"use client";

import { useEffect, useState } from "react";
import { useLang } from "@/lib/i18n";
import { CURRENCIES, formatLocal, formatUSD, symbolFor, useMoney } from "@/lib/money";

/// One tap between dollars and the shop's own money, on every page that shows
/// sales. Sales are signed in dollars, so this only changes how they are shown.
export function CurrencySwitch({ className = "" }: { className?: string }) {
  const { currency, setCurrency, rate, rateReady } = useMoney();
  const { t } = useLang();

  // The local button keeps the last local currency while dollars are showing.
  const [local, setLocal] = useState("NGN");
  useEffect(() => {
    if (currency !== "USD") setLocal(currency);
  }, [currency]);

  const pill = (code: string) => (
    <button
      type="button"
      onClick={() => setCurrency(code)}
      aria-pressed={currency === code}
      className={`rounded-full px-3 py-1.5 text-sm font-semibold transition ${currency === code ? "bg-ink-900 text-white" : "text-ink-600 hover:text-ink-900"}`}
    >
      {symbolFor(code)} {code}
    </button>
  );

  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${className}`}>
      <div className="flex items-center rounded-full bg-white p-1 ring-1 ring-ink-200" role="group" aria-label="Show amounts in">
        {pill(local)}
        {pill("USD")}
        <select
          value=""
          onChange={(e) => e.target.value && setCurrency(e.target.value)}
          className="w-[5.5rem] cursor-pointer rounded-full bg-transparent px-2 py-1.5 text-sm text-ink-500"
          aria-label="Choose another currency"
        >
          <option value="">{t("cur.other")}</option>
          {CURRENCIES.filter((c) => c.code !== "USD" && c.code !== local).map((c) => (
            <option key={c.code} value={c.code}>
              {c.label} ({c.symbol})
            </option>
          ))}
        </select>
      </div>
      {currency !== "USD" && (
        <span className="text-xs text-ink-500" aria-live="polite">
          {rateReady && rate ? t("cur.rate", { a: formatUSD(1), b: formatLocal(rate, currency) }) : t("cur.wait")}
        </span>
      )}
    </div>
  );
}
