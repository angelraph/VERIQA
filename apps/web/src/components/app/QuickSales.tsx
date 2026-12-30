"use client";

import { useState } from "react";
import type { SaleRecord } from "@/lib/api";
import { formatTyped, useMoney } from "@/lib/money";
import { csvFile, saveFile } from "@/lib/debtText";
import { removeQuickSale, type QuickSale, type useQuickSales } from "@/lib/quickSales";
import type { useIdentity } from "@/lib/identity";
import { Button, Card, ErrorText } from "@/components/ui";

type Quick = ReturnType<typeof useQuickSales>;
const typed = (s: QuickSale) => formatTyped(s.local ?? { currency: "USD", amount: s.amountUSD });

/// Sales saved without the customer, kept apart from the confirmed ones.
export function QuickSalesCard({ id, quick, since }: { id: ReturnType<typeof useIdentity>; quick: Quick; since: number }) {
  const money = useMoney();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [all, setAll] = useState(false);
  const rows = quick.all.filter((s) => new Date(s.timestamp).getTime() >= since);
  const live = rows.filter((s) => !s.cancelledAt);

  async function remove(s: QuickSale) {
    if (!window.confirm(`Remove this sale of ${typed(s)}? It stays in the list, marked as removed.`)) return;
    setError(null);
    setBusy(s.id);
    try {
      await removeQuickSale(id, s.id);
      await quick.refetch();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  function download() {
    const lines = rows.map((s) => [
      new Date(s.timestamp).toLocaleString(),
      s.local?.currency ?? "USD",
      s.local?.amount ?? s.amountUSD,
      Number(s.amountUSD.toFixed(2)),
      s.seller ?? "",
      s.cancelledAt ? "Removed" : s.customerConfirmed ? "Customer confirmed" : "Saved by the shop",
    ]);
    saveFile("veriga-recorded-by-shop.csv", csvFile([["Date", "Currency", "Amount", "In US dollars", "Sold by", "Status"], ...lines]));
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Saved without scanning</h2>
          <p className="mt-1 max-w-xl text-sm text-ink-500">
            Real sales, counted in all your totals. Only your shop can see them.
          </p>
        </div>
        {rows.length > 0 && (
          <button onClick={download} className="rounded-full bg-white px-4 py-2 text-sm font-semibold ring-1 ring-ink-200 hover:ring-ink-300">
            Download
          </button>
        )}
      </div>
      {quick.locked ? (
        <Button variant="secondary" className="mt-4" loading={quick.loading} onClick={quick.open}>
          Show them (your wallet will ask to sign)
        </Button>
      ) : rows.length === 0 ? (
        <p className="mt-4 text-sm text-ink-400">None in this period.</p>
      ) : (
        <>
          <div className="mt-4 text-sm text-ink-600">
            <b>{money.label(live.reduce((a, s) => a + money.of(s), 0))}</b> from {live.length} {live.length === 1 ? "sale" : "sales"}
          </div>
          <ul className="mt-2 divide-y divide-ink-100 text-sm">
            {(all ? rows : rows.slice(0, 10)).map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className={`font-semibold tabular-nums ${s.cancelledAt ? "text-ink-400 line-through" : ""}`}>{typed(s)}</div>
                  <div className="truncate text-xs text-ink-500">
                    {new Date(s.timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                    {s.seller && ` · ${s.seller}`}
                    {s.waiting && " · waiting for network"}
                    {s.customerConfirmed && <span className="text-mint-600"> · customer confirmed{s.amountUSD <= 5000 && ", saving on QIE"}</span>}
                  </div>
                </div>
                {s.cancelledAt ? (
                  <span className="text-xs text-ink-400">Removed</span>
                ) : (
                  <button disabled={busy === s.id} onClick={() => remove(s)} className="rounded-full px-3 py-1.5 text-xs font-medium text-ink-500 ring-1 ring-ink-200 disabled:opacity-40">
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
          {rows.length > 10 && (
            <button onClick={() => setAll((v) => !v)} className="link mt-2 text-sm">
              {all ? "Show less" : `Show all ${rows.length}`}
            </button>
          )}
        </>
      )}
      <ErrorText error={error ?? (quick.locked ? quick.error : null)} />
    </Card>
  );
}

/// What each cashier sold, so an owner who is away can check the team. Shown
/// once at least one sale came from a cashier's phone.
export function SellersCard({ sales, quick, since }: { sales: SaleRecord[]; quick: Quick; since: number }) {
  const money = useMoney();
  const by = new Map<string, { count: number; total: number; unconfirmed: number }>();
  const add = (name: string | null | undefined, amount: number, confirmed: boolean) => {
    const k = name || "";
    const row = by.get(k) ?? { count: 0, total: 0, unconfirmed: 0 };
    by.set(k, { count: row.count + 1, total: row.total + amount, unconfirmed: row.unconfirmed + (confirmed ? 0 : 1) });
  };
  const recent = (t: string) => new Date(t).getTime() >= since;
  for (const s of sales) if (recent(s.timestamp)) add(quick.sellers[s.invoiceRef.toLowerCase()], money.of(s), true);
  for (const s of quick.all) if (!s.cancelledAt && recent(s.timestamp)) add(s.seller, money.of(s), Boolean(s.customerConfirmed));
  if (![...by.keys()].some(Boolean)) return null;
  return (
    <Card>
      <h2 className="font-semibold">Who sold what</h2>
      <ul className="mt-3 divide-y divide-ink-100 text-sm">
        {[...by.entries()]
          .sort((a, b) => b[1].total - a[1].total)
          .map(([name, r]) => (
            <li key={name} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <div className="truncate font-medium">{name || "Owner, or no name saved"}</div>
                <div className="text-xs text-ink-500">
                  {r.count} {r.count === 1 ? "sale" : "sales"}
                  {r.unconfirmed > 0 && `, ${r.unconfirmed} without scanning`}
                </div>
              </div>
              <div className="font-semibold tabular-nums">{money.label(r.total)}</div>
            </li>
          ))}
      </ul>
    </Card>
  );
}
