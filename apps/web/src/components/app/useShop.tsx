"use client";

import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useActor } from "@/lib/team";
import { useLang } from "@/lib/i18n";
import { useMerchant } from "@/lib/useMerchant";
import { fetchMerchantSales, type SaleRecord } from "@/lib/api";
import { useDefaultCurrency } from "@/lib/money";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";

/// Everything the merchant pages need about the current shop.
export function useShop() {
  const { id, member, shop } = useActor();
  const client = useQueryClient();
  const m = useMerchant(shop);
  useDefaultCurrency(m.registered ? m.profile.currency : undefined);
  const sales = useQuery({
    queryKey: ["sales", id.address],
    // Confirmed sales never change, so once they are here only new ones are asked for.
    queryFn: async () => {
      const before = client.getQueryData<SaleRecord[]>(["sales", id.address]);
      if (before && before.length > 100) {
        const recent = await fetchMerchantSales(id.address!, 100);
        const seen = new Set(recent.map((s) => s.receiptId));
        const older = before.filter((s) => !seen.has(s.receiptId));
        if (older.length < before.length) return [...recent, ...older];
      }
      return fetchMerchantSales(id.address!, 5000);
    },
    enabled: Boolean(id.address && m.registered && !member),
    refetchInterval: 30_000,
  });
  return { id, m, member, shop, sales: sales.data ?? [], salesLoading: sales.isLoading };
}

/// Shown instead of a merchant page when this device has no shop yet.
export function ShopGate({ children }: { children: ReactNode }) {
  const { id, m } = useShop();
  const { t } = useLang();
  if (id.address && m.loading) {
    return (
      <div className="space-y-4">
        <div className="skeleton h-10 w-64" />
        <div className="grid gap-3 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton h-24 rounded-2xl" />
          ))}
        </div>
        <div className="skeleton h-72 rounded-2xl" />
      </div>
    );
  }
  if (!id.address || !m.registered) {
    return (
      <div className="mx-auto max-w-lg py-10 text-center">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-brand-soft text-2xl">🏪</div>
        <h1 className="mt-5 text-2xl font-bold">{t("poster.noShop")}</h1>
        <p className="mt-2 text-ink-500">{t("shop.open")}</p>
        <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link href="/onboard" className="rounded-full bg-brand px-6 py-3 font-semibold text-white shadow-glow">
            {t("nav.openShop")}
          </Link>
          <ConnectWalletButton />
        </div>
        <Link href="/restore" className="mt-8 flex items-center justify-between gap-3 rounded-2xl bg-white p-4 text-left text-sm ring-1 ring-ink-200 transition hover:ring-violet-300">
          <span>
            <span className="block font-semibold text-ink-900">{t("rs.lost")}</span>
            <span className="text-ink-500">{t("rs.dontOpen")}</span>
          </span>
          <span className="shrink-0 font-semibold text-violet-700">{t("rs.lostGo")} ›</span>
        </Link>
        <Link href="/join" className="mt-3 block rounded-2xl bg-violet-50 p-4 text-sm font-medium text-violet-900 ring-1 ring-violet-200/60">
          {t("tm.workHere")} <span className="underline">{t("tm.workJoin")}</span>
        </Link>
      </div>
    );
  }
  return <>{children}</>;
}
