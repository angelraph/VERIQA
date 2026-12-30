"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useShop, ShopGate } from "@/components/app/useShop";
import type { LocalAmount, SaleRecord } from "@/lib/api";
import { shorten, useMoney } from "@/lib/money";
import { SellersCard } from "@/components/app/QuickSales";
import { csvFile, saveFile } from "@/lib/debtText";
import { downloadProof } from "@/lib/ledger";
import { removeQuickSale, useQuickSales, type QuickSale } from "@/lib/quickSales";
import { Button, Card, ErrorText, ShopBadge, TierBadge, TxLink, Stat, Empty } from "@/components/ui";

type Filter = "all" | "settled" | "attested" | "shop";
type Row = (SaleRecord & { shop?: undefined }) | { shop: QuickSale; receiptId: string; timestamp: string; amountUSD: number; local?: LocalAmount | null; repaidToPoolUSD: 0; tier: "shop" | "attested" };
const when = (t: string) => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
type Range = "7" | "30" | "90" | "all";

const salesCount = (n: number) => `${n} ${n === 1 ? "sale" : "sales"}`;

export default function SalesPage() {
  return (
    <ShopGate>
      <Sales />
    </ShopGate>
  );
}

function RemoveSale({ s, busy, remove }: { s: QuickSale; busy: string | null; remove: (s: QuickSale) => void }) {
  if (s.cancelledAt) return <span className="text-xs text-ink-400">Removed</span>;
  return (
    <button disabled={busy === s.id} onClick={() => remove(s)} className="rounded-full px-3 py-1 text-xs font-medium text-ink-500 ring-1 ring-ink-200 disabled:opacity-40">
      Remove
    </button>
  );
}

/// Where a sale is on QIE, and the owner's way to open its seal for a lender.
function OnQie({ s, proof }: { s: QuickSale; proof: (s: QuickSale) => void }) {
  if (!s.txHash) return s.cancelledAt ? null : <span className="text-xs text-ink-400">Going on QIE</span>;
  return (
    <span className="flex items-center gap-2 text-xs">
      <TxLink hash={s.txHash} label="On QIE" />
      <button onClick={() => proof(s)} className="link text-xs">
        Proof
      </button>
    </span>
  );
}

function Sales() {
  const { id, sales } = useShop();
  const money = useMoney();
  const quick = useQuickSales(id);
  const [filter, setFilter] = useState<Filter>("all");
  const [range, setRange] = useState<Range>("30");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const PAGE = 25;

  const everySale = useMemo<Row[]>(() => {
    const own = quick.all.map((s) => ({ shop: s, receiptId: s.id, timestamp: s.timestamp, amountUSD: s.amountUSD, local: s.local, repaidToPoolUSD: 0 as const, tier: s.customerConfirmed ? ("attested" as const) : ("shop" as const) }));
    return [...sales, ...own].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }, [sales, quick.all]);

  const rows = useMemo(() => {
    const since = range === "all" ? 0 : Date.now() - Number(range) * 86_400_000;
    const s = q.trim().toLowerCase();
    return everySale.filter(
      (r) =>
        (filter === "all" || r.tier === filter) &&
        new Date(r.timestamp).getTime() >= since &&
        (!s || (r.shop ? (r.shop.seller ?? "").toLowerCase().includes(s) : r.payer.toLowerCase().includes(s) || r.receiptId === s.replace("#", "") || r.txHash.toLowerCase().includes(s)))
    );
  }, [everySale, filter, range, q]);

  const sum = (xs: typeof rows) => xs.reduce((a, r) => a + money.of(r), 0);
  // A removed sale stays visible but never counts.
  const live = rows.filter((r) => !r.shop?.cancelledAt);
  const total = sum(live);
  const settled = live.filter((r) => r.tier === "settled");
  const scanned = live.filter((r) => r.tier === "attested");
  const byShop = live.filter((r) => r.tier === "shop");
  const repaid = rows.reduce((a, r) => a + r.repaidToPoolUSD, 0);
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);
  const since = range === "all" ? 0 : Date.now() - Number(range) * 86_400_000;

  async function remove(s: QuickSale) {
    if (!window.confirm(`Remove this sale of ${money.label(money.of(s))}? It stays in the list, marked as removed.`)) return;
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

  async function proof(s: QuickSale) {
    setError(null);
    try {
      await downloadProof(id, s.id);
    } catch (e) {
      setError(e);
    }
  }

  function download() {
    const lines = rows.map((r) => [
      when(r.timestamp),
      r.local?.currency ?? "USD",
      r.local?.amount ?? r.amountUSD,
      Number(r.amountUSD.toFixed(2)),
      r.shop ? r.shop.seller ?? "" : quick.sellers[r.invoiceRef.toLowerCase()] ?? "",
      r.shop ? (r.shop.cancelledAt ? "Removed" : r.shop.customerConfirmed ? "Customer confirmed" : "Saved by the shop") : r.tier === "settled" ? "Paid in crypto" : "Customer confirmed",
      r.shop ? "" : r.receiptId,
      r.shop ? r.shop.txHash ?? "" : r.txHash,
    ]);
    saveFile("veriga-sales.csv", csvFile([["Date", "Currency", "Amount", "In US dollars", "Sold by", "Status", "Receipt", "QIE transaction"], ...lines]));
  }

  return (
    <div className="space-y-5">
      {quick.locked && (
        <Card>
          <p className="text-sm text-ink-600">Sales you saved without scanning are private, so your wallet has to sign before they show and count here.</p>
          <Button variant="secondary" className="mt-3" loading={quick.loading} onClick={quick.open}>
            Show all my sales
          </Button>
          <ErrorText error={quick.error} />
        </Card>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">Sales</h1>
          <p className="mt-1 text-ink-500">Every sale in one place and on QIE, scanned or not. Strangers can't see the amount of a sale you saved without scanning.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={download} disabled={!rows.length} className="rounded-full bg-white px-4 py-2 text-sm font-semibold ring-1 ring-ink-200 hover:ring-ink-300 disabled:opacity-40">
            Download
          </button>
          <Link href="/sell" className="shrink-0 whitespace-nowrap rounded-full bg-brand px-4 py-2 text-sm font-semibold text-white shadow-glow">
            Record a sale
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Total" value={money.label(total)} hint={salesCount(live.length)} />
        <Stat label="Paid in crypto" value={money.label(sum(settled))} hint={salesCount(settled.length)} />
        <Stat label="Cash, confirmed" value={money.label(sum(scanned))} hint={salesCount(scanned.length)} />
        <Stat label="Saved by the shop" value={money.label(sum(byShop))} hint={quick.locked ? "not shown yet" : salesCount(byShop.length)} />
      </div>

      <Card className="!p-0">
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-2">
            {(["all", "attested", "shop", "settled"] as Filter[]).map((f) => (
              <button
                key={f}
                onClick={() => {
                  setFilter(f);
                  setPage(0);
                }}
                className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${filter === f ? "bg-ink-900 text-white" : "bg-canvas text-ink-600 ring-1 ring-ink-200"}`}
              >
                {f === "all" ? "All" : f === "settled" ? "Paid in crypto" : f === "shop" ? "Saved by the shop" : "Cash, confirmed"}
              </button>
            ))}
            <select
              value={range}
              onChange={(e) => {
                setRange(e.target.value as Range);
                setPage(0);
              }}
              className="rounded-full bg-canvas px-3 py-1.5 text-sm ring-1 ring-ink-200"
              aria-label="Date range"
            >
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="all">All time</option>
            </select>
          </div>
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(0);
            }}
            placeholder="Search seller, customer or receipt #"
            className="input max-w-sm rounded-full py-2 text-sm"
            aria-label="Search sales"
          />
        </div>

        {shown.length === 0 ? (
          <div className="p-6">
            <Empty title="No sales match">Try a wider date range or clear the search.</Empty>
          </div>
        ) : (
          <>
          {/* A phone is too narrow for the table, so each sale is one row that opens its receipt. */}
          <ul className="divide-y divide-ink-100 md:hidden">
            {shown.map((r) =>
              r.shop ? (
                <li key={r.receiptId} className="px-4 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className={`font-semibold tabular-nums ${r.shop.cancelledAt ? "text-ink-400 line-through" : "text-ink-900"}`}>{money.label(money.of(r))}</span>
                    <span className="text-xs text-ink-500">{when(r.timestamp)}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <ShopBadge confirmed={r.shop.customerConfirmed} />
                      {r.shop.seller && <span className="truncate text-xs text-ink-600">{r.shop.seller}</span>}
                    </span>
                    <span className="flex items-center gap-3">
                      <OnQie s={r.shop} proof={proof} />
                      <RemoveSale s={r.shop} busy={busy} remove={remove} />
                    </span>
                  </div>
                </li>
              ) : (
              <li key={r.receiptId}>
                <Link href={`/receipt/${r.receiptId}`} className="block px-4 py-3 transition active:bg-canvas">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="font-semibold tabular-nums text-ink-900">{money.label(money.of(r))}</span>
                    <span className="text-xs text-ink-500">{new Date(r.timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <TierBadge tier={r.tier} method={r.method} />
                    <span className="text-xs text-ink-500">
                      #{r.receiptId} · <span className="font-mono">{shorten(r.payer)}</span>
                    </span>
                  </div>
                  {r.repaidToPoolUSD > 0 && <div className="mt-1 text-xs text-ink-500">{money.show(r.repaidToPoolUSD)} went to your advance</div>}
                </Link>
              </li>
              )
            )}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-canvas text-left text-xs text-ink-500">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Receipt</th>
                  <th className="px-3 py-2.5 font-medium">Date</th>
                  <th className="px-3 py-2.5 font-medium">Evidence</th>
                  <th className="px-3 py-2.5 font-medium">Customer</th>
                  <th className="px-3 py-2.5 text-right font-medium">Amount</th>
                  <th className="px-3 py-2.5 text-right font-medium">To advance</th>
                  <th className="px-5 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {shown.map((r) =>
                  r.shop ? (
                    <tr key={r.receiptId}>
                      <td className="px-5 py-3">
                        <OnQie s={r.shop} proof={proof} />
                      </td>
                      <td className="px-3 py-3 text-ink-600">{when(r.timestamp)}</td>
                      <td className="px-3 py-3">
                        <ShopBadge confirmed={r.shop.customerConfirmed} />
                      </td>
                      <td className="px-3 py-3 text-xs text-ink-500">{r.shop.seller ? `Sold by ${r.shop.seller}` : "Not scanned"}</td>
                      <td className={`px-3 py-3 text-right font-semibold tabular-nums ${r.shop.cancelledAt ? "text-ink-400 line-through" : ""}`}>{money.label(money.of(r))}</td>
                      <td className="px-3 py-3 text-right text-ink-500">None</td>
                      <td className="px-5 py-3 text-right">
                        <RemoveSale s={r.shop} busy={busy} remove={remove} />
                      </td>
                    </tr>
                  ) : (
                  <tr key={r.receiptId} className="transition hover:bg-canvas/70">
                    <td className="px-5 py-3">
                      <Link href={`/receipt/${r.receiptId}`} className="font-medium text-ink-900 hover:text-violet-700">
                        #{r.receiptId}
                      </Link>
                    </td>
                    <td className="px-3 py-3 text-ink-600">{new Date(r.timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</td>
                    <td className="px-3 py-3">
                      <TierBadge tier={r.tier} method={r.method} />
                    </td>
                    <td className="px-3 py-3 font-mono text-xs text-ink-500">{shorten(r.payer)}</td>
                    <td className="px-3 py-3 text-right font-semibold tabular-nums">{money.label(money.of(r))}</td>
                    <td className="px-3 py-3 text-right tabular-nums text-ink-500">{r.repaidToPoolUSD ? money.show(r.repaidToPoolUSD) : "None"}</td>
                    <td className="px-5 py-3 text-right">
                      <TxLink hash={r.txHash} label="Tx" />
                    </td>
                  </tr>
                  )
                )}
              </tbody>
            </table>
          </div>
          </>
        )}
        {rows.length > PAGE && (
          <div className="flex items-center justify-between border-t border-ink-100 px-5 py-3 text-sm">
            <span className="text-ink-500">
              {page * PAGE + 1} to {Math.min(rows.length, (page + 1) * PAGE)} of {rows.length}
            </span>
            <div className="flex gap-2">
              <button disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="rounded-full px-3 py-1.5 ring-1 ring-ink-200 disabled:opacity-40">
                Previous
              </button>
              <button disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage((p) => p + 1)} className="rounded-full px-3 py-1.5 ring-1 ring-ink-200 disabled:opacity-40">
                Next
              </button>
            </div>
          </div>
        )}
      </Card>

      {repaid > 0 && <p className="text-sm text-ink-500">{money.show(repaid)} of these sales went to your advance.</p>}
      <ErrorText error={error} />
      <SellersCard sales={sales} quick={quick} since={since} />
    </div>
  );
}
