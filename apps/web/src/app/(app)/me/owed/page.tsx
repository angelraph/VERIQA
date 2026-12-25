"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { PrivateKeyAccount } from "viem/accounts";
import type { DebtRecord } from "@/lib/api";
import { postAction } from "@/lib/appActions";
import { getDeviceAccount } from "@/lib/deviceKey";
import { useIdentity } from "@/lib/identity";
import { useMerchant } from "@/lib/useMerchant";
import { formatTyped, useMoney } from "@/lib/money";
import { joinLink, storedReferrer } from "@/lib/share";
import { useLang } from "@/lib/i18n";
import { Badge, Card, Empty, ErrorText } from "@/components/ui";
import { dueDate } from "@/components/app/DebtRow";
import { PaymentAsk } from "@/components/app/PaymentAsk";

type Mine = { debt: DebtRecord; shop: string };

/// Everything this phone confirmed for any shop: what shops owe this person as
/// a supplier, and what they owe shops as a customer.
export default function OwedPage() {
  const { t } = useLang();
  const money = useMoney();
  const id = useIdentity();
  const m = useMerchant(id.address);
  // Links are always confirmed with the phone's own key, even next to a wallet.
  const [acct, setAcct] = useState<PrivateKeyAccount | null | undefined>(undefined);
  const [book, setBook] = useState("/onboard");
  useEffect(() => {
    setAcct(getDeviceAccount());
    setBook(joinLink(storedReferrer()));
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const q = useQuery({
    queryKey: ["owed", acct?.address],
    queryFn: () => postAction<{ debts: Mine[] }>("/growth/debts/mine", acct!, "mine.list", {}).then((d) => d.debts),
    enabled: Boolean(acct),
    refetchInterval: 60_000,
  });

  async function answer(d: DebtRecord, payId: string, received: boolean) {
    const what = received ? "received" : "refuse";
    setBusy(true);
    setError(null);
    try {
      await postAction(`/growth/debts/${d.id}/${what}`, acct!, `debt.${what}`, { id: d.id, payId });
    } catch (e) {
      setError(e);
    } finally {
      // Even after an error: it may have been saved and only the answer lost.
      await q.refetch();
      setBusy(false);
    }
  }

  const all = q.data ?? [];
  const isOpen = ({ debt }: Mine) => !debt.settledAt && !debt.cancelledAt;
  const closed = all.filter((x) => !isOpen(x));
  const loading = acct === undefined || (Boolean(acct) && q.isLoading);

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">{t("o.title")}</h1>
        <p className="mt-1 text-ink-500">{t("o.body")}</p>
      </div>
      {loading && <div className="skeleton h-40 rounded-2xl" />}
      {!loading && all.length === 0 && !q.error && <Empty title={t("nav.owed")}>{t("o.empty")}</Empty>}
      <ErrorText error={error ?? q.error} />

      {(["supplier", "customer"] as const).map((side) => {
        const open = all.filter((x) => isOpen(x) && x.debt.direction === side);
        if (open.length === 0) return null;
        const total = open.reduce((s, { debt: d }) => s + money.of({ amountUSD: d.balanceUSD, local: d.local && { currency: d.currency, amount: d.balance } }), 0);
        return (
          <Card key={side} className="!p-0">
            <div className="flex items-center justify-between gap-3 p-5 sm:p-6">
              <h2 className="font-semibold">{t(side === "supplier" ? "o.owedMe" : "o.iOwe")}</h2>
              <div className="font-display text-2xl font-extrabold tabular-nums">{money.label(total)}</div>
            </div>
            <ul className="divide-y divide-ink-100 border-t border-ink-100">
              {open.map(({ debt: d, shop }) => (
                <li key={d.id} className="px-5 py-3 sm:px-6">
                  <Link href={`/d#${d.id}`} className="flex items-center justify-between gap-3 hover:text-violet-700">
                    <span className="min-w-0">
                      <span className="block font-medium">{shop}</span>
                      <span className="block text-xs text-ink-500">
                        {[d.note, d.dueAt && t("d.due").replace("{date}", dueDate(d.dueAt))].filter(Boolean).join(", ")}
                      </span>
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">{formatTyped({ currency: d.currency, amount: d.balance })} ›</span>
                  </Link>
                  {side === "supplier" &&
                    d.payments
                      .filter((p) => p.state === "waiting")
                      .map((p) => <PaymentAsk key={p.id} shop={shop} amount={formatTyped({ currency: d.currency, amount: p.amount })} busy={busy} onAnswer={(yes) => answer(d, p.id, yes)} />)}
                </li>
              ))}
            </ul>
          </Card>
        );
      })}

      {closed.length > 0 && (
        <Card className="!p-0">
          <h2 className="p-5 font-semibold sm:p-6">{t("o.done")}</h2>
          <ul className="divide-y divide-ink-100 border-t border-ink-100 text-sm">
            {closed.slice(0, 30).map(({ debt: d, shop }) => (
              <li key={d.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-ink-500 sm:px-6">
                <span className="truncate">
                  {shop}
                  {d.note ? `, ${d.note}` : ""}
                </span>
                <span className="flex shrink-0 items-center gap-2 tabular-nums">
                  {formatTyped({ currency: d.currency, amount: d.total })}
                  <Badge tone={d.cancelledAt ? "slate" : "mint"}>{t(d.cancelledAt ? "o.cancelled" : "o.paid")}</Badge>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {!m.loading && !m.registered && (
        <Card className="bg-gradient-to-br from-violet-50 to-white">
          <div className="font-bold">{t("o.book")}</div>
          <p className="mt-1 text-sm text-ink-600">{t("o.bookBody")}</p>
          <a href={book} className="mt-3 block rounded-full bg-brand py-3 text-center font-semibold text-white shadow-glow">
            {t("o.book")}
          </a>
        </Card>
      )}
    </div>
  );
}
