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
import { QuickSalesCard, SellersCard } from "@/components/app/QuickSales";
import { useQuickSales } from "@/lib/quickSales";
import { JoinRequests, MemberToday } from "@/components/app/Team";

export default function TodayPage() {
  return (
    <ShopGate>
      <WhoseDay />
    </ShopGate>
  );
}

/// A sales person sees their own sales. The owner sees the whole shop.
function WhoseDay() {
  const { id, m, member } = useShop();
  return member ? <MemberToday id={id} member={member} shopName={m.qieName ?? m.profile.name} /> : <Today />;
}

function hourLabel(h: number) {
  const d = new Date();
  d.setHours(h, 0, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: "numeric" });
}

function Today() {
  const { id, m, sales } = useShop();
  const quick = useQuickSales(id);
  const money = useMoney();
  const q = useQuery({ queryKey: ["today", id.address], queryFn: () => fetchToday(id.address!), enabled: Boolean(id.address), refetchInterval: 20_000 });
  const d = q.data;
  // Sales the shop saved itself are added to the day, and always shown apart
  // from the ones a customer confirmed.
  const midnight = new Date().setHours(0, 0, 0, 0);
  const dayBefore = new Date(midnight).setDate(new Date(midnight).getDate() - 1);
  const live = quick.all.filter((s) => !s.cancelledAt);
  const at = (s: { timestamp: string }) => new Date(s.timestamp).getTime();
  const own = live.filter((s) => at(s) >= midnight);
  const ownBefore = live.filter((s) => at(s) >= dayBefore && at(s) < midnight);
  const usdOf = (xs: typeof own) => xs.reduce((a, s) => a + s.amountUSD, 0);
  const ownTotal = own.reduce((a, s) => a + money.of(s), 0);
  const confirmed = d ? money.total(d.today.volumeUSD, d.today.typed) : "";
  const taken = d ? money.label(money.totalOf(d.today.volumeUSD, d.today.typed) + ownTotal) : "";
  const count = (d?.today.sales ?? 0) + own.length;
  const before = d ? d.yesterday.volumeUSD + usdOf(ownBefore) : 0;
  const ownOn = (date: string) => live.filter((s) => new Date(s.timestamp).toLocaleDateString("en-CA") === date).length;
  const owed = d ? money.total(d.owed.amountUSD, d.owed.typed) : "";
  const change = d && before > 0 ? Math.round(((d.today.volumeUSD + usdOf(own) - before) / before) * 100) : null;

  function share() {
    if (!d) return;
    const lines = [
      `📊 ${m.profile.name}, today on Veriga`,
      `🧾 ${count} sale${count === 1 ? "" : "s"}, ${taken}`,
      `🙋 ${d.today.customers} customer${d.today.customers === 1 ? "" : "s"} (${d.today.newCustomers} new)`,
      d.today.bestHour !== null ? `⏰ Busiest around ${hourLabel(d.today.bestHour)}` : null,
      d.owed.count ? `📒 ${d.owed.count} still owe ${owed}` : null,
      own.length ? `✅ ${d.today.sales} confirmed by the customer, ${own.length} recorded by the shop.` : `Every sale is confirmed by the customer and saved on QIE.`,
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

      <JoinRequests id={id} />

      <Card className="bg-brand-soft">
        <div className="text-sm text-ink-500">Taken today</div>
        <div className="mt-1 font-display text-5xl font-extrabold tabular-nums">{d ? taken : <span className="skeleton inline-block h-12 w-40" />}</div>
        {d && (
          <div className="mt-2 text-sm text-ink-600">
            {count} sale{count === 1 ? "" : "s"}
            {change !== null && (
              <span className={`ml-2 font-semibold ${change >= 0 ? "text-mint-600" : "text-rose-600"}`}>
                {change >= 0 ? "▲" : "▼"} {Math.abs(change)}% vs yesterday
              </span>
            )}
            {change === null && d.yesterday.sales + ownBefore.length === 0 && <span className="ml-2 text-ink-400">No sales yesterday</span>}
          </div>
        )}
        {d && own.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-600">
            <span>
              <b>{confirmed}</b> confirmed by customers
            </span>
            <span>
              <b>{money.label(ownTotal)}</b> saved by the shop
            </span>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Customers" value={d?.today.customers} />
        <Tile label="New faces" value={d?.today.newCustomers} />
        <Tile label="Busiest hour" value={d ? (d.today.bestHour !== null ? hourLabel(d.today.bestHour) : "None yet") : undefined} />
        <Link href="/dashboard/debts" className="block">
          <Tile label="Still owed" value={d ? (d.owed.count ? owed : "Nothing") : undefined} hint={d?.owed.count ? `${d.owed.count} people` : undefined} />
        </Link>
      </div>

      <Card>
        <h2 className="font-semibold">Last 7 days</h2>
        <div className="mt-4">
          <Bars values={(d?.week ?? []).map((w) => ({ label: new Date(w.date + "T12:00:00").toLocaleDateString(undefined, { weekday: "short" }), value: w.sales + ownOn(w.date) }))} height={110} />
        </div>
      </Card>

      {d && count === 0 && !quick.locked && (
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

      <SellersCard sales={sales} quick={quick} since={midnight} />
      {(quick.locked || quick.all.some((s) => at(s) >= midnight)) && <QuickSalesCard id={id} quick={quick} since={midnight} />}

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
