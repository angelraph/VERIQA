"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { useQueryClient } from "@tanstack/react-query";
import { decideMember, joinTeamLink, matchCode, saveTeamSale, useTeam, useTeamTodo, type Membership, type TeamPerson } from "@/lib/team";
import { removeQuickSale, useQuickSales, type QuickSale } from "@/lib/quickSales";
import type { useIdentity } from "@/lib/identity";
import { formatTyped, useMoney } from "@/lib/money";
import { shareText } from "@/lib/share";
import { isStaffDevice } from "@/lib/deviceKey";
import { useLang } from "@/lib/i18n";
import { WhatsAppButton } from "@/components/WhatsAppIcon";
import { Button, Card, ErrorText } from "@/components/ui";

type Owner = ReturnType<typeof useIdentity>;

function useDecide(id: Owner) {
  const { t } = useLang();
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  async function decide(p: TeamPerson, approve: boolean) {
    if (!approve && p.state === "active" && !window.confirm(t("tm.removeAsk", { name: p.name }))) return;
    setError(null);
    setBusy(p.wallet);
    try {
      await decideMember(id, p.wallet, approve);
      await client.invalidateQueries({ queryKey: ["team"] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }
  return { decide, busy, error };
}

function Waiting({ p, busy, decide }: { p: TeamPerson; busy: string | null; decide: (p: TeamPerson, approve: boolean) => void }) {
  const { t } = useLang();
  return (
    <li className="rounded-2xl bg-amber-50 p-4 ring-1 ring-amber-200">
      <div className="text-sm text-amber-900">
        <b>{p.name}</b> {t("tm.wants")}
      </div>
      <div className="mt-1 text-xs text-amber-900">{t("tm.codeCheck", { code: matchCode(p.wallet) })}</div>
      <div className="mt-3 flex gap-2">
        <Button loading={busy === p.wallet} onClick={() => decide(p, true)}>
          {t("tm.approve")}
        </Button>
        <Button variant="secondary" disabled={busy === p.wallet} onClick={() => decide(p, false)}>
          {t("tm.refuse")}
        </Button>
      </div>
    </li>
  );
}

/// People asking to sell for this shop, where the owner looks every day.
export function JoinRequests({ id }: { id: Owner }) {
  const team = useTeam(id, { every: 60_000 });
  const { decide, busy, error } = useDecide(id);
  const waiting = (team.data?.members ?? []).filter((p) => p.state === "waiting");
  if (!waiting.length) return null;
  return (
    <div>
      <ul className="space-y-3">
        {waiting.map((p) => (
          <Waiting key={p.wallet} p={p} busy={busy} decide={decide} />
        ))}
      </ul>
      <ErrorText error={error} />
    </div>
  );
}

const ASKED = "veriga.teamAsked";

/// One plain question for a new owner, so nobody has to find this in Settings.
/// Either answer makes it go away.
export function TeamQuestion() {
  const { t } = useLang();
  const [show, setShow] = useState(false);
  useEffect(() => {
    try {
      setShow(!localStorage.getItem(ASKED) && !isStaffDevice());
    } catch {
      setShow(false);
    }
  }, []);
  function answered() {
    try {
      localStorage.setItem(ASKED, "1");
    } catch {
      // It asks again next time.
    }
    setShow(false);
  }
  if (!show) return null;
  return (
    <Card>
      <h2 className="text-lg font-semibold">{t("tm.q")}</h2>
      <p className="mt-1 text-sm text-ink-500">{t("tm.qBody")}</p>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Link href="/dashboard/settings#team" onClick={answered} className="rounded-full bg-ink-900 py-3 text-center text-sm font-semibold text-white">
          {t("tm.qYes")}
        </Link>
        <Button variant="secondary" onClick={answered}>
          {t("tm.qNo")}
        </Button>
      </div>
    </Card>
  );
}

/// Settings: the code sales people scan, and everyone who sells for the shop.
export function TeamCard({ id, shopName }: { id: Owner; shopName: string }) {
  const { t } = useLang();
  const [opened, setOpened] = useState(false);
  const team = useTeam(id, { opened, every: 8_000 });
  const { decide, busy, error } = useDecide(id);
  if (!id.address) return null;
  const link = joinTeamLink(id.address);
  const members = team.data?.members ?? [];
  const waiting = members.filter((p) => p.state === "waiting");
  const active = members.filter((p) => p.state === "active");
  const locked = id.mode === "wallet" && !team.data;

  return (
    <Card>
      <h2 id="team" className="scroll-mt-24 font-semibold">
        {t("tm.title")}
      </h2>
      <p className="mt-1 text-sm text-ink-500">{t("tm.body")}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-[auto_1fr] sm:items-center">
        <div className="mx-auto w-fit rounded-2xl bg-white p-3 ring-1 ring-ink-200 sm:mx-0">
          <QRCodeSVG value={link} size={168} />
        </div>
        <div className="space-y-3 text-sm text-ink-600">
          <ol className="list-decimal space-y-1 pl-5">
            <li>{t("tm.step1")}</li>
            <li>{t("tm.step2")}</li>
            <li>{t("tm.step3")}</li>
          </ol>
          <p className="font-medium text-ink-800">{t("tm.forever")}</p>
          <WhatsAppButton onClick={() => shareText(t("tm.invite", { shop: shopName }), link)}>{t("tm.send")}</WhatsAppButton>
        </div>
      </div>

      {locked ? (
        <Button variant="secondary" className="mt-5" loading={team.isFetching} onClick={() => (opened ? void team.refetch() : setOpened(true))}>
          {t("tm.show")}
        </Button>
      ) : (
        <>
          {waiting.length > 0 && (
            <ul className="mt-5 space-y-3">
              {waiting.map((p) => (
                <Waiting key={p.wallet} p={p} busy={busy} decide={decide} />
              ))}
            </ul>
          )}
          <div className="mt-5 text-sm font-medium text-ink-700">{active.length ? t("tm.count", { n: active.length }) : t("tm.nobody")}</div>
          {active.length > 0 && (
            <ul className="mt-1 divide-y divide-ink-100 text-sm">
              {active.map((p) => (
                <li key={p.wallet} className="flex items-center justify-between gap-3 py-2.5">
                  <span className="truncate font-medium">{p.name}</span>
                  <button disabled={busy === p.wallet} onClick={() => decide(p, false)} className="rounded-full px-3 py-1.5 text-xs font-medium text-rose-600 ring-1 ring-ink-200 disabled:opacity-40">
                    {t("tm.remove")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {id.mode === "wallet" && <WalletTodo id={id} />}
        </>
      )}
      <ErrorText error={error ?? (locked ? team.error : null)} />
    </Card>
  );
}

/// A wallet asks its owner every time, so these are saved one tap at a time.
function WalletTodo({ id }: { id: Owner }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const todo = useTeamTodo(id, open);
  const [done, setDone] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const left = (todo.data?.sales ?? []).filter((s) => !done.includes(s.saleRef));

  async function next() {
    setError(null);
    setBusy(true);
    try {
      await saveTeamSale(id, left[0]);
      setDone((d) => [...d, left[0].saleRef]);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-4">
      {!todo.data ? (
        <Button variant="secondary" loading={todo.isFetching} onClick={() => (open ? void todo.refetch() : setOpen(true))}>
          {t("tm.todoShow")}
        </Button>
      ) : left.length ? (
        <Button loading={busy} onClick={next}>
          {t("tm.todoSave", { n: left.length })}
        </Button>
      ) : (
        <p className="text-sm text-ink-500">{t("tm.todoNone")}</p>
      )}
      <ErrorText error={error ?? todo.error} />
    </div>
  );
}

/// The Today page on a sales person's phone: only what they sold themselves.
export function MemberToday({ id, member, shopName }: { id: Owner; member: Membership; shopName: string }) {
  const { t, locale } = useLang();
  const money = useMoney();
  const quick = useQuickSales(id, member.shop);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const midnight = new Date().setHours(0, 0, 0, 0);
  const rows = quick.all.filter((s) => new Date(s.timestamp).getTime() >= midnight);
  const live = rows.filter((s) => !s.cancelledAt);
  const typed = (s: QuickSale) => formatTyped(s.local ?? { currency: "USD", amount: s.amountUSD });

  async function remove(s: QuickSale) {
    if (!window.confirm(t("tm.undoAsk", { amount: typed(s) }))) return;
    setError(null);
    setBusy(s.id);
    try {
      await removeQuickSale(id, s.id, member.shop);
      await quick.refetch();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">{t("tm.mine")}</h1>
        <p className="mt-1 text-ink-500">
          {member.name}, {shopName}
          <br />
          {new Date().toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" })}
        </p>
      </div>
      <Card className="bg-brand-soft">
        <div className="text-sm text-ink-500">{t("tm.sold")}</div>
        <div className="mt-1 break-words font-display text-4xl font-extrabold tabular-nums sm:text-5xl">{money.label(live.reduce((a, s) => a + money.of(s), 0))}</div>
        <div className="mt-2 text-sm text-ink-600">{live.length === 1 ? t("tm.sale1") : t("tm.saleN", { n: live.length })}</div>
      </Card>
      <Card>
        {rows.length === 0 ? (
          <p className="text-sm text-ink-500">{t("tm.none")}</p>
        ) : (
          <ul className="divide-y divide-ink-100 text-sm">
            {rows.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className={`font-semibold tabular-nums ${s.cancelledAt ? "text-ink-400 line-through" : ""}`}>{typed(s)}</div>
                  <div className="text-xs text-ink-500">
                    {new Date(s.timestamp).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })}
                    {s.customerConfirmed && <span className="text-mint-600"> · {t("tm.confirmed")}</span>}
                    {s.waiting && ` · ${t("tm.offline")}`}
                  </div>
                </div>
                {s.cancelledAt ? (
                  <span className="text-xs text-ink-400">{t("tm.removed")}</span>
                ) : (
                  !s.customerConfirmed && (
                    <button disabled={busy === s.id} onClick={() => remove(s)} className="rounded-full px-3 py-1.5 text-xs font-medium text-ink-500 ring-1 ring-ink-200 disabled:opacity-40">
                      {t("tm.remove")}
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
        <ErrorText error={error ?? quick.error} />
      </Card>
    </div>
  );
}
