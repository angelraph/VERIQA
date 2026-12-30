"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { explorerAddress } from "@veriga/shared";
import { API_BASE, ADDR } from "@/lib/config";
import { shorten } from "@/lib/money";
import { PageHero } from "@/components/site/sections";
import { Card, LiveDot } from "@/components/ui";

type Level = "ok" | "warn" | "down";
type RowLevel = Level | "unknown";

interface HealthReport {
  ok: boolean;
  checkedAt: string;
  db: { ok: boolean; level: Level };
  sync: { level: Level; indexedTo: string | null; chainHead: string | null; blocksBehind: number | null };
  relayer: { level: Level; enabled: boolean; address: string | null; balanceQIE: string | null; lowThresholdQIE: string };
  lastSale: { at: string | null; minutesAgo: number | null };
  errorsLastDay?: number | null;
}

/// The deep check answers 503 with the same report when something is down,
/// so read the body either way. Only a network failure or a non-report body
/// counts as "can't reach the API".
async function fetchHealth(): Promise<HealthReport> {
  const res = await fetch(`${API_BASE}/health?deep`, { cache: "no-store" });
  const body = (await res.json().catch(() => null)) as Partial<HealthReport> | null;
  if (!body || !body.sync || !body.db || !body.relayer || !body.lastSale) throw new Error(`Health check failed: ${res.status}`);
  return body as HealthReport;
}

const STYLES: Record<RowLevel, { dot: string; pill: string; label: string }> = {
  ok: { dot: "bg-mint-500", pill: "bg-mint-50 text-mint-600", label: "Working" },
  warn: { dot: "bg-amber-500", pill: "bg-amber-50 text-amber-600", label: "Degraded" },
  down: { dot: "bg-rose-500", pill: "bg-rose-50 text-rose-600", label: "Down" },
  unknown: { dot: "bg-ink-300", pill: "bg-canvas text-ink-500", label: "Checking" },
};

function ago(minutes: number): string {
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} days ago`;
}

function qie(raw: string): string {
  const n = Number(raw);
  return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 4 }) : raw;
}

interface Row {
  name: string;
  level: RowLevel;
  line: string;
  detail?: ReactNode;
}

function buildRows(h: HealthReport | undefined, failed: boolean): Row[] {
  if (failed) {
    return [
      { name: "App", level: "down", line: "This page loaded, but it can't reach the Veriga API right now. Shops may not be able to record sales until it's back." },
      { name: "Indexer sync", level: "unknown", line: "Unknown while the API is unreachable." },
      { name: "Relayer gas", level: "unknown", line: "Unknown while the API is unreachable." },
      { name: "Database", level: "unknown", line: "Unknown while the API is unreachable." },
      { name: "Last sale", level: "unknown", line: "Unknown while the API is unreachable." },
    ];
  }
  if (!h) {
    return ["App", "Indexer sync", "Relayer gas", "Database", "Last sale"].map((name) => ({ name, level: "unknown" as const, line: "Checking now." }));
  }

  const s = h.sync;
  const syncLine =
    s.level === "ok"
      ? "New sales from QIE mainnet show up within a minute or two."
      : s.level === "warn"
        ? "We're behind the chain. New sales are safe on-chain but may take a few minutes to appear here."
        : s.blocksBehind === null
          ? "We can't compare our progress with the chain right now. Sales are still safe on-chain."
          : "Syncing has fallen well behind. Sales are safe on-chain and will appear once we catch up.";

  const r = h.relayer;
  const relayerLine = !r.enabled
    ? "Sponsored transactions are switched off, so shops pay their own small network fee for now."
    : r.level === "ok"
      ? "Veriga pays the QIE network fee for shops and customers, and the fee wallet has plenty."
      : r.level === "warn" && r.balanceQIE === null
        ? "We couldn't read the fee wallet's balance just now. Sponsored transactions are probably still fine."
        : r.level === "warn"
          ? "The fee wallet is running low. Sponsored transactions still work, and we're topping it up."
          : "The fee wallet is nearly empty, so sponsored transactions may fail until it's topped up.";

  const ls = h.lastSale;
  const saleLevel: RowLevel = !h.db.ok ? "down" : ls.minutesAgo === null ? "warn" : ls.minutesAgo <= 24 * 60 ? "ok" : "warn";
  const saleLine =
    ls.minutesAgo === null
      ? "No sales indexed yet."
      : `The most recent sale on Veriga was recorded ${ago(ls.minutesAgo)}.${ls.minutesAgo > 24 * 60 ? " Quiet days happen. That alone isn't an outage." : ""}`;

  const errors = h.errorsLastDay;
  const appDetail = typeof errors === "number" ? `${errors.toLocaleString()} error${errors === 1 ? "" : "s"} logged in the last 24 hours` : undefined;

  return [
    { name: "App", level: "ok", line: "The website is up and the Veriga API is answering.", detail: appDetail },
    {
      name: "Indexer sync",
      level: s.level,
      line: syncLine,
      detail:
        s.indexedTo && s.chainHead ? (
          <>
            Block {Number(s.indexedTo).toLocaleString()} of {Number(s.chainHead).toLocaleString()}, {s.blocksBehind?.toLocaleString()} behind
          </>
        ) : undefined,
    },
    {
      name: "Relayer gas",
      level: r.level,
      line: relayerLine,
      detail: r.address ? (
        <>
          {r.balanceQIE !== null ? `${qie(r.balanceQIE)} QIE, ` : ""}alert below {qie(r.lowThresholdQIE)} QIE ·{" "}
          <a className="link" href={explorerAddress(r.address)} target="_blank" rel="noreferrer">
            {shorten(r.address)}
          </a>
        </>
      ) : undefined,
    },
    {
      name: "Database",
      level: h.db.level,
      line: h.db.ok ? "Shop profiles, sales history and scores are loading normally." : "We can't reach the database. Dashboards may be empty, but every sale is still safe on-chain.",
    },
    {
      name: "Last sale",
      level: saleLevel,
      line: h.db.ok ? saleLine : "Unknown while the database is unreachable.",
      detail: ls.at ? new Date(ls.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : undefined,
    },
  ];
}

const CONTRACTS: { name: string; address: string | undefined; what: string }[] = [
  { name: "MerchantRegistry", address: ADDR.registry, what: "Which wallets are registered shops" },
  { name: "PaymentReceipts", address: ADDR.receipts, what: "Crypto payments and receipts for cash sales" },
  { name: "SalesLedger", address: ADDR.ledger, what: "Every other sale: sealed ones, and confirmed ones of any size" },
  { name: "WorkingCapitalPool", address: ADDR.pool, what: "Advances and automatic repayments" },
  { name: "TrustScoreOracle", address: ADDR.oracle, what: "Published trust scores" },
  { name: "VerigaForwarder", address: ADDR.forwarder, what: "Checks signatures on sponsored transactions" },
  { name: "LenderVault", address: ADDR.vault, what: "Lender deposits and withdrawals" },
];

export default function StatusPage() {
  const q = useQuery({ queryKey: ["status-health"], queryFn: fetchHealth, refetchInterval: 30_000, retry: 1 });
  const failed = q.isError && !q.data;
  const rows = buildRows(q.data, failed);
  const levels = rows.map((r) => r.level);
  const overall: RowLevel = levels.includes("down") ? "down" : levels.includes("warn") ? "warn" : levels.includes("unknown") ? "unknown" : "ok";
  const headline =
    overall === "ok"
      ? "Everything is running."
      : overall === "warn"
        ? "Running, with a hiccup."
        : overall === "down"
          ? "Part of Veriga is having trouble."
          : "Checking Veriga's health.";

  return (
    <>
      <PageHero eyebrow="System status" title={headline} muted="Checked every 30 seconds against QIE mainnet and our own servers.">
        <div className="mt-6 inline-flex items-center gap-2 text-sm text-ink-500">
          <LiveDot />
          {q.data ? `Last checked ${new Date(q.dataUpdatedAt).toLocaleTimeString()}` : failed ? "Can't reach the API, retrying" : "Connecting"}
        </div>
      </PageHero>

      <section className="container-page space-y-4 pb-16">
        <Card className="p-0 sm:p-0">
          <ul className="divide-y divide-ink-100">
            {rows.map((row) => {
              const st = STYLES[row.level];
              return (
                <li key={row.name} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-start sm:gap-4 sm:px-6">
                  <div className="flex items-center gap-3 sm:w-44 sm:shrink-0 sm:pt-0.5">
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} aria-hidden />
                    <span className="font-semibold text-ink-900">{row.name}</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm leading-6 text-ink-600">{row.line}</p>
                    {row.detail && <p className="mt-0.5 text-xs text-ink-500 tabular-nums">{row.detail}</p>}
                  </div>
                  <span className={`self-start rounded-full px-2.5 py-0.5 text-xs font-semibold ${st.pill}`}>{st.label}</span>
                </li>
              );
            })}
          </ul>
        </Card>

        <div className="grid gap-4 md:grid-cols-2">
          <Card className="h-full">
            <h2 className="font-semibold">What this page checks</h2>
            <p className="mt-2 text-sm leading-6 text-ink-500">
              Our API reads the latest block on QIE mainnet and compares it with the last block we&apos;ve indexed. It also checks the balance of the
              wallet that pays network fees for shops, that our database answers, and when the last sale came in. Nothing here is cached for more than
              a few seconds.
            </p>
            <p className="mt-2 text-sm leading-6 text-ink-500">
              If something is amber or red, sales are still written to the chain and nobody can change them. A slow indexer only means they take longer
              to show up in Veriga. You can always check the contracts directly.
            </p>
            <div className="mt-4 flex flex-wrap gap-3 text-sm">
              <Link className="link" href="/traction">
                Live traction
              </Link>
              <Link className="link" href="/security">
                Security
              </Link>
              <a className="link" href={`${API_BASE}/health?deep`} target="_blank" rel="noreferrer">
                Raw health JSON
              </a>
            </div>
          </Card>
          <Card className="h-full">
            <h2 className="font-semibold">Contracts on the QIE explorer</h2>
            <ul className="mt-3 space-y-2 text-sm">
              {CONTRACTS.filter((c) => c.address).map((c) => (
                <li key={c.name} className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-ink-500">
                    <span className="font-medium text-ink-900">{c.name}</span> · {c.what}
                  </span>
                  <a className="link tabular-nums" href={explorerAddress(c.address as string)} target="_blank" rel="noreferrer">
                    {shorten(c.address as string)}
                  </a>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </section>
    </>
  );
}
