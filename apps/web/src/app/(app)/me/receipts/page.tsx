"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useIdentity } from "@/lib/identity";
import { getTestCustomerAccount } from "@/lib/deviceKey";
import { fetchCustomerReceipts, decodeProfile, type CustomerReceipt } from "@/lib/api";
import { FriendsIBrought } from "@/components/app/FriendCards";
import { useMoney, timeAgo } from "@/lib/money";
import { Card, Empty, TierBadge, Stat, Badge } from "@/components/ui";

type Row = CustomerReceipt & { test: boolean };

/// Receipts this phone confirmed as a customer. On a shop's own phone, a
/// one-device test confirms with a saved test-customer key, so those receipts
/// are listed here too and marked as tests.
export default function MyReceiptsPage() {
  const id = useIdentity();
  const money = useMoney();
  const [testAddr, setTestAddr] = useState<string | null>(null);
  useEffect(() => setTestAddr(getTestCustomerAccount()?.address ?? null), []);

  const addresses = [id.address, testAddr].filter((a): a is `0x${string}` => Boolean(a));
  const receipts = useQuery({
    queryKey: ["receipts", ...addresses],
    queryFn: async () => {
      const lists = await Promise.all(
        addresses.map(async (a) => (await fetchCustomerReceipts(a)).map((r) => ({ ...r, test: a === testAddr }) as Row))
      );
      return lists.flat().sort((x, y) => new Date(y.timestamp).getTime() - new Date(x.timestamp).getTime());
    },
    enabled: addresses.length > 0,
    refetchInterval: 30_000,
  });
  const list = receipts.data ?? [];

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">My receipts</h1>
        <p className="mt-1 text-ink-500">Every purchase you confirmed, at any Veriga shop.</p>
      </div>
      <FriendsIBrought />
      {addresses.length === 0 ? (
        <Empty title="No receipts on this device yet">Confirm a purchase at any Veriga shop, or connect your wallet to see receipts paid in crypto.</Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="col-span-2 min-w-0 sm:order-last sm:col-span-1">
              <Stat label="Total spent" value={<span className="break-all">{money.label(list.reduce((a, r) => a + money.of(r), 0))}</span>} />
            </div>
            <Stat label="Receipts" value={list.length} />
            <Stat label="Shops" value={new Set(list.map((r) => r.merchant)).size} />
          </div>
          {list.length > 0 && (
            <Card>
              <h2 className="font-semibold">Your shops</h2>
              <p className="mt-1 text-sm text-ink-500">Where you buy, and how often. Some shops reward regular customers.</p>
              <ul className="mt-3 divide-y divide-ink-100 text-sm">
                {byShop(list, money.of).map((s) => (
                  <li key={s.merchant}>
                    <Link href={`/m/${s.qieName ?? s.merchant}`} className="flex items-center justify-between gap-3 py-2.5 hover:text-violet-700">
                      <span className="truncate font-medium">{s.name}</span>
                      <span className="shrink-0 text-ink-500">
                        {s.visits} visit{s.visits === 1 ? "" : "s"}, {money.label(s.spent)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card className="bg-brand-soft">
            <p className="text-sm text-ink-700">
              Each receipt is your proof of purchase for returns and warranties. It also helps the shops you buy from build credit.
            </p>
          </Card>
          {receipts.isLoading ? (
            <div className="skeleton h-48 rounded-2xl" />
          ) : list.length === 0 ? (
            <Empty title="Nothing yet">
              Your receipts appear here the moment you confirm a purchase. If this phone runs a shop, its own sales are under Sales instead.
            </Empty>
          ) : (
            <Card className="!p-0">
              <ul className="divide-y divide-ink-100">
                {list.map((r) => (
                  <li key={r.receiptId}>
                    <Link href={`/receipt/${r.receiptId}`} className="flex items-center justify-between gap-3 px-5 py-4 transition hover:bg-canvas">
                      <div className="min-w-0">
                        <div className="truncate font-medium">{r.merchantQieName ?? decodeProfile(r.merchantProfileURI).name}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-500">
                          <TierBadge tier={r.tier} method={r.method} />
                          {r.test && <Badge>Test on this phone</Badge>}
                          {timeAgo(r.timestamp)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-semibold tabular-nums">{money.label(money.of(r))}</div>
                        <div className="text-xs text-ink-500">#{r.receiptId}</div>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function byShop(list: Row[], valueOf: (r: Row) => number) {
  const by = new Map<string, { merchant: string; name: string; qieName: string | null; visits: number; spent: number }>();
  for (const r of list) {
    if (r.test) continue;
    const s = by.get(r.merchant) ?? { merchant: r.merchant, name: r.merchantQieName ?? decodeProfile(r.merchantProfileURI).name, qieName: r.merchantQieName, visits: 0, spent: 0 };
    s.visits += 1;
    s.spent += valueOf(r);
    by.set(r.merchant, s);
  }
  return [...by.values()].sort((a, b) => b.visits - a.visits);
}
