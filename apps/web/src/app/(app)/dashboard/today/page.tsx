"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useShop, ShopGate } from "@/components/app/useShop";
import { fetchToday } from "@/lib/api";
import { useMoney } from "@/lib/money";
import { shareText, siteOrigin } from "@/lib/share";
import { Card } from "@/components/ui";
import { Bars } from "@/components/Sparkline";
import { WhatsAppButton } from "@/components/WhatsAppIcon";
import { AlertsCard } from "@/components/app/GrowthCards";

export default function TodayPage() {
  return (
    <ShopGate>
      <Today />
    </ShopGate>
  );
}

function hourLabel(h: number) {
  const d = new Date();
  d.setHours(h, 0, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: "numeric" });
}

function Today() {
  const { id, m } = useShop();
  const money = useMoney();
  const q = useQuery({ queryKey: ["today", id.address], queryFn: () => fetchToday(id.address!), enabled: Boolean(id.address), refetchInterval: 20_000 });
  const d = q.data;
  const fmt = money.show;
  // Sales typed in the chosen currency count exactly; the rest is converted.
  const typed = d?.today.typed?.[money.currency];
  const taken = d ? (typed ? money.label(money.of({ amountUSD: typed.usd, local: { currency: money.currency, amount: typed.amount } }) + money.of({ amountUSD: Math.max(0, d.today.volumeUSD - typed.usd) })) : fmt(d.today.volumeUSD)) : "";
  const change = d && d.yesterday.volumeUSD > 0 ? Math.round(((d.today.volumeUSD - d.yesterday.volumeUSD) / d.yesterday.volumeUSD) * 100) : null;

  function share() {
    if (!d) return;
    const lines = [
      `📊 ${m.profile.name}, today on Veriga`,
      `🧾 ${d.today.sales} sale${d.today.sales === 1 ? "" : "s"}, ${taken}`,
      `🙋 ${d.today.customers} customer${d.today.customers === 1 ? "" : "s"} (${d.today.newCustomers} new)`,
      d.today.bestHour !== null ? `⏰ Busiest around ${hourLabel(d.today.bestHour)}` : null,
      d.owed.count ? `📒 ${d.owed.count} still owe ${fmt(d.owed.amountUSD)}` : null,
      `Every sale is confirmed by the customer and saved on QIE.`,
    ].filter(Boolean);
    shareText(lines.join("\n"), `${siteOrigin()}/m/${m.qieName ?? id.address}`);
  }

  return (
    <div className="max-w-3xl space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">Today</h1>
          <p className="mt-1 text-ink-500">{new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}. Updates by itself.</p>
        </div>
        <WhatsAppButton onClick={share}>Send today&apos;s summary</WhatsAppButton>
      </div>

      <Card className="bg-brand-soft">
        <div className="text-sm text-ink-500">Taken today</div>
        <div className="mt-1 font-display text-5xl font-extrabold tabular-nums">{d ? taken : <span className="skeleton inline-block h-12 w-40" />}</div>
        {d && (
          <div className="mt-2 text-sm text-ink-600">
            {d.today.sales} sale{d.today.sales === 1 ? "" : "s"}
            {change !== null && (
              <span className={`ml-2 font-semibold ${change >= 0 ? "text-mint-600" : "text-rose-600"}`}>
                {change >= 0 ? "▲" : "▼"} {Math.abs(change)}% vs yesterday
              </span>
            )}
            {change === null && d.yesterday.sales === 0 && <span className="ml-2 text-ink-400">No sales yesterday</span>}
          </div>
        )}
      </Card>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Customers" value={d?.today.customers} />
        <Tile label="New faces" value={d?.today.newCustomers} />
        <Tile label="Busiest hour" value={d ? (d.today.bestHour !== null ? hourLabel(d.today.bestHour) : "None yet") : undefined} />
        <Link href="/dashboard/debts" className="block">
          <Tile label="Still owed" value={d ? (d.owed.count ? fmt(d.owed.amountUSD) : "Nothing") : undefined} hint={d?.owed.count ? `${d.owed.count} people` : undefined} />
        </Link>
      </div>

      <Card>
        <h2 className="font-semibold">Last 7 days</h2>
        <div className="mt-4">
          <Bars values={(d?.week ?? []).map((w) => ({ label: new Date(w.date + "T12:00:00").toLocaleDateString(undefined, { weekday: "short" }), value: w.sales }))} height={110} />
        </div>
      </Card>

      {d && d.today.sales === 0 && (
        <Card>
          <h2 className="font-semibold">No sales recorded yet today</h2>
          <p className="mt-1 text-sm text-ink-500">Put your poster where customers pay, so every sale gets confirmed even when you are busy.</p>
          <div className="mt-3 flex gap-2">
            <Link href="/sell" className="rounded-full bg-brand px-4 py-2 text-sm font-semibold text-white shadow-glow">
              Record a sale
            </Link>
            <Link href="/poster" className="rounded-full bg-white px-4 py-2 text-sm font-semibold ring-1 ring-ink-200">
              Print poster
            </Link>
          </div>
        </Card>
      )}

      <AlertsCard signer={id} />
    </div>
  );
}

function Tile({ label, value, hint }: { label: string; value: string | number | undefined; hint?: string }) {
  return (
    <div className="h-full rounded-2xl bg-white p-4 shadow-card ring-1 ring-ink-200/60">
      <div className="text-xs text-ink-500">{label}</div>
      <div className="mt-1 font-display text-2xl font-bold tabular-nums">{value ?? <span className="skeleton inline-block h-7 w-12" />}</div>
      {hint && <div className="text-xs text-ink-400">{hint}</div>}
    </div>
  );
}
