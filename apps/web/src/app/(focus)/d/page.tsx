"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchDebt } from "@/lib/api";
import { postAction } from "@/lib/appActions";
import { getOrCreateDeviceAccount } from "@/lib/deviceKey";
import { formatTyped } from "@/lib/money";
import { joinLink, rememberReferrer } from "@/lib/share";
import { useLang } from "@/lib/i18n";
import { Button, Card, ErrorText, Spinner } from "@/components/ui";
import { LanguageSwitch } from "@/components/LanguageSwitch";

/// The customer's side of the debt book: one tap to agree they owe the shop.
/// The link carries the debt id after "#", so it never reaches a server log.
export default function ConfirmDebtPage() {
  const { t } = useLang();
  const [debtId, setDebtId] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const h = window.location.hash.slice(1);
    setDebtId(/^[0-9a-f]{32}$/.test(h) ? h : null);
  }, []);

  const q = useQuery({ queryKey: ["debt", debtId], queryFn: () => fetchDebt(debtId!), enabled: Boolean(debtId) });
  useEffect(() => {
    if (q.data) rememberReferrer(q.data.debt.merchant);
  }, [q.data]);

  async function act(what: "confirm" | "cancel") {
    setBusy(true);
    setError(null);
    try {
      const acct = getOrCreateDeviceAccount();
      await postAction(`/growth/debts/${debtId}/${what}`, acct, `debt.${what}`, { id: debtId });
      await q.refetch();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (debtId === undefined || q.isLoading) {
    return (
      <div className="grid place-items-center py-24">
        <Spinner className="h-8 w-8 text-violet-600" />
      </div>
    );
  }
  if (!debtId || !q.data) {
    return (
      <Card className="text-center">
        <h1 className="text-xl font-bold">{t("c.badLink")}</h1>
        <p className="mt-2 text-sm text-ink-500">{t("c.askAgain")}</p>
      </Card>
    );
  }

  const { debt, shop } = q.data;
  const amount = (n: number) => formatTyped({ currency: debt.currency, amount: n });
  const partPaid = debt.paid > 0 && debt.balance > 0;
  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <LanguageSwitch />
      </div>
      <Card className="text-center">
        <div className="text-sm text-ink-500">{shop}</div>
        <div className="mt-4 font-display text-5xl font-extrabold tabular-nums">{amount(partPaid ? debt.balance : debt.total)}</div>
        {partPaid && (
          <div className="mt-2 text-sm text-ink-500">
            {t("d.left")} · {t("d.paidSoFar")}: {amount(debt.paid)} / {amount(debt.total)}
          </div>
        )}
        {debt.note && <div className="mt-2 text-ink-600">{debt.note}</div>}
        {debt.cancelledAt ? (
          <div className="mt-6 rounded-2xl bg-canvas p-4 font-semibold text-ink-600">{t("d.cancelled")}</div>
        ) : debt.settledAt ? (
          <div className="mt-6 rounded-2xl bg-mint-50 p-4 font-semibold text-mint-700">{t("d.paid")}</div>
        ) : debt.confirmedAt ? (
          <div className="mt-6 rounded-2xl bg-mint-50 p-4 font-semibold text-mint-700">✓ {t("d.done")}</div>
        ) : (
          <>
            <h1 className="mt-6 text-xl font-bold">{t("d.title")}</h1>
            <p className="mt-1 text-sm text-ink-500">{t("d.body").replace("{shop}", shop)}</p>
            <div className="mt-6 grid gap-2">
              <Button className="w-full py-4 text-lg" loading={busy} onClick={() => act("confirm")}>
                {t("d.yes")}
              </Button>
            </div>
          </>
        )}
        {/* Only the phone that confirmed the debt can agree to cancel it. */}
        {debt.cancelAskedBy === "shop" && !debt.settledAt && debt.customerWallet === getOrCreateDeviceAccount().address && (
          <div className="mt-4 rounded-2xl bg-amber-50 p-4">
            <div className="font-semibold text-ink-900">{t("d.cancelAsk").replace("{shop}", shop)}</div>
            <Button variant="secondary" className="mt-3 w-full" loading={busy} onClick={() => act("cancel")}>
              {t("d.cancelYes")}
            </Button>
          </div>
        )}
        <ErrorText error={error} />
      </Card>
      <Card className="bg-gradient-to-br from-violet-50 to-white">
        <div className="font-bold">{t("c.ownShop")}</div>
        <p className="mt-1 text-sm text-ink-600">{t("c.ownShopBody")}</p>
        <a href={joinLink(debt.merchant)} className="mt-3 block rounded-full bg-brand py-3 text-center font-semibold text-white shadow-glow">
          {t("c.ownShopCta")}
        </a>
      </Card>
    </div>
  );
}
