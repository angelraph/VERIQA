"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { fetchDebt } from "@/lib/api";
import { postAction, randomId } from "@/lib/appActions";
import { getOrCreateDeviceAccount } from "@/lib/deviceKey";
import { dueDate } from "@/lib/debtText";
import { formatTyped } from "@/lib/money";
import { joinLink, rememberReferrer } from "@/lib/share";
import { useLang } from "@/lib/i18n";
import { Button, Card, ErrorText, Spinner } from "@/components/ui";
import { PaymentAsk } from "@/components/app/PaymentAsk";
import { LanguageSwitch } from "@/components/LanguageSwitch";

/// The other side of the debt book: a customer agrees they owe the shop, or a
/// supplier agrees what the shop owes them and confirms each payment.
/// The link carries the debt id after "#", so it never reaches a server log.
export default function ConfirmDebtPage() {
  const { t } = useLang();
  const [debtId, setDebtId] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const h = window.location.hash.slice(1);
    setDebtId(/^[0-9a-f]{32}$/.test(h) ? h : null);
    // A second link opened in the same tab only changes the part after "#",
    // so start fresh instead of showing the first one.
    const another = () => window.location.reload();
    window.addEventListener("hashchange", another);
    return () => window.removeEventListener("hashchange", another);
  }, []);

  const q = useQuery({ queryKey: ["debt", debtId], queryFn: () => fetchDebt(debtId!), enabled: Boolean(debtId) });
  useEffect(() => {
    if (q.data) rememberReferrer(q.data.debt.merchant);
  }, [q.data]);

  const [got, setGot] = useState("");
  const attempt = useRef<{ key: string; id: string } | null>(null);

  async function act(what: "confirm" | "cancel" | "dispute" | "pay" | "received" | "refuse", extra: object = {}) {
    setBusy(true);
    setError(null);
    try {
      const acct = getOrCreateDeviceAccount();
      await postAction(`/growth/debts/${debtId}/${what}`, acct, `debt.${what}`, { id: debtId, ...extra });
      attempt.current = null;
      setGot("");
    } catch (e) {
      setError(e);
    } finally {
      // Even after an error: it may have been saved and only the answer lost.
      await q.refetch();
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
  const supplier = debt.direction === "supplier";
  const mine = debt.customerWallet === getOrCreateDeviceAccount().address;
  const waiting = debt.payments.filter((p) => p.state === "waiting");
  const say = (key: string, values: Record<string, string> = {}) => Object.entries({ shop, ...values }).reduce((s, [k, v]) => s.replace(`{${k}}`, v), t(key));

  function recordReceived() {
    const n = Number(got);
    if (attempt.current?.key !== String(n)) attempt.current = { key: String(n), id: randomId() };
    return act("pay", { payId: attempt.current.id, amount: n });
  }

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
            {t("d.left")} · {t(supplier ? "s.receivedSoFar" : "d.paidSoFar")}: {amount(debt.paid)} / {amount(debt.total)}
          </div>
        )}
        {debt.note && <div className="mt-2 text-ink-600">{debt.note}</div>}
        {debt.dueAt && debt.balance > 0 && <div className="mt-1 text-sm text-ink-500">{say("d.due", { date: dueDate(debt.dueAt) })}</div>}
        {debt.rebate?.state === "open" && debt.dueAt && (
          <div className="mt-4 rounded-2xl bg-amber-50 p-4 text-sm font-medium text-amber-900">{say("d.offer", { date: dueDate(debt.dueAt), amount: amount(debt.rebate.amount), left: amount(debt.payNow) })}</div>
        )}
        {debt.rebate?.state === "given" && <div className="mt-4 text-sm font-medium text-mint-700">{say("d.offGiven", { amount: amount(debt.rebate.amount) })}</div>}
        {debt.cancelledAt ? (
          <div className="mt-6 rounded-2xl bg-canvas p-4 font-semibold text-ink-600">{t(supplier ? "s.cancelled" : "d.cancelled")}</div>
        ) : debt.settledAt ? (
          <div className="mt-6 rounded-2xl bg-mint-50 p-4 font-semibold text-mint-700">{t(supplier ? "s.paidAll" : "d.paid")}</div>
        ) : debt.confirmedAt ? (
          <div className="mt-6 rounded-2xl bg-mint-50 p-4 font-semibold text-mint-700">✓ {t("d.done")}</div>
        ) : (
          <>
            <h1 className="mt-6 text-xl font-bold">{supplier ? say("s.title") : t("d.title")}</h1>
            {supplier ? (
              debt.waiting > 0 && <p className="mt-1 text-ink-600">{say("s.paidAlready", { amount: amount(debt.waiting), left: amount(Math.round((debt.balance - debt.waiting) * 100) / 100) })}</p>
            ) : (
              <p className="mt-1 text-sm text-ink-500">{say("d.body")}</p>
            )}
            {debt.disputedAt && <div className="mt-4 rounded-2xl bg-amber-50 p-4 text-sm font-medium text-amber-900">{say("d.told")}</div>}
            <div className="mt-6 grid gap-2">
              <Button className="w-full py-4 text-lg" loading={busy} onClick={() => act("confirm", supplier ? { payIds: waiting.map((p) => p.id) } : {})}>
                {t(supplier ? "s.yes" : "d.yes")}
              </Button>
              {!debt.disputedAt && (
                <Button variant="ghost" disabled={busy} onClick={() => act("dispute")}>
                  {t("d.no")}
                </Button>
              )}
            </div>
          </>
        )}
        {supplier && mine && debt.balance > 0 && !debt.cancelledAt && (
          <>
            {waiting.map((p) => (
              <PaymentAsk key={p.id} shop={shop} amount={amount(p.amount)} busy={busy} onAnswer={(yes) => act(yes ? "received" : "refuse", { payId: p.id })} />
            ))}
            {waiting.length === 0 && (
              <div className="mt-4 text-left">
                <label className="text-sm text-ink-600">
                  {t("s.record")} ({debt.currency})
                  <input value={got} onChange={(e) => setGot(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" placeholder="0" className="input mt-1" />
                </label>
                <Button variant="secondary" className="mt-2 w-full" loading={busy} disabled={!(Number(got) > 0) || Number(got) > debt.balance} onClick={recordReceived}>
                  {t("s.save")}
                </Button>
              </div>
            )}
          </>
        )}
        {/* Only the phone that confirmed the debt can agree to cancel it. */}
        {debt.cancelAskedBy === "shop" && !debt.settledAt && !debt.cancelledAt && mine && (
          <div className="mt-4 rounded-2xl bg-amber-50 p-4">
            <div className="font-semibold text-ink-900">{t("d.cancelAsk").replace("{shop}", shop)}</div>
            <Button variant="secondary" className="mt-3 w-full" loading={busy} onClick={() => act("cancel")}>
              {t("d.cancelYes")}
            </Button>
          </div>
        )}
        <ErrorText error={error} />
        {mine && (
          <Link href="/me/owed" className="mt-5 block text-sm font-medium text-violet-700 underline">
            {t("o.seeAll")}
          </Link>
        )}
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
