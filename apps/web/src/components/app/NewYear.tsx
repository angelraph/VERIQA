"use client";

import { useEffect, useMemo, useState } from "react";
import type { LocalAmount } from "@/lib/api";
import { useLang } from "@/lib/i18n";
import { formatTyped, groupTyped, symbolFor, useFx, useMoney } from "@/lib/money";
import { goalProgress, monthOf, readGoal, saveGoal, type Goal } from "@/lib/goal";
import { joinLink, openWhatsApp } from "@/lib/share";
import { drawCard, type CardContent } from "@/lib/yearCard";
import { Button, Card, ErrorText, Progress } from "@/components/ui";
import { WhatsAppButton } from "@/components/WhatsAppIcon";

type AnySale = { timestamp: string; amountUSD: number; local?: LocalAmount | null };
/// Wallet shops sign before their private sales can be counted.
interface Private {
  locked: boolean;
  loading: boolean;
  open: () => void;
}

const YEAR = 2026;
const UNTIL = new Date(2027, 1, 1).getTime();
/// With fewer sales than this, a look back has nothing to show.
const ENOUGH = 5;
const HIDDEN = "veriga.card2026.hidden";

/// A picture of the shop's year to share in January. Whoever opens its link and
/// starts a shop counts as brought in by this one.
export function YearCard({ shop, name, city, since, score, confirmed, own, ready, secret }: { shop: string; name: string; city?: string; since?: string; score: number; confirmed: AnySale[]; own: (AnySale & { customerConfirmed?: boolean })[]; ready: boolean; secret: Private }) {
  const { t, locale } = useLang();
  const money = useMoney();
  const [show, setShow] = useState(false);
  const [withAmount, setWithAmount] = useState(false);
  const [pic, setPic] = useState<{ file: File; url: string } | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    try {
      setShow(Date.now() < UNTIL && localStorage.getItem(HIDDEN) !== shop);
    } catch {
      setShow(Date.now() < UNTIL);
    }
  }, [shop]);

  const year = useMemo(() => {
    const inYear = <T extends AnySale>(xs: T[]) => xs.filter((s) => new Date(s.timestamp).getFullYear() === YEAR);
    const a = inYear(confirmed);
    const b = inYear(own);
    const days = new Map<string, { at: Date; sum: number }>();
    let total = 0;
    for (const s of [...a, ...b]) {
      const at = new Date(s.timestamp);
      const d = days.get(at.toDateString()) ?? { at, sum: 0 };
      d.sum += money.of(s);
      total += money.of(s);
      days.set(at.toDateString(), d);
    }
    const best = [...days.values()].sort((x, y) => y.sum - x.sum)[0];
    return { count: a.length + b.length, confirmed: a.length + b.filter((s) => s.customerConfirmed).length, best: best?.at ?? null, total };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmed, own, money.currency, money.rate]);

  const look = year.count >= ENOUGH;
  const day = year.best?.toLocaleDateString(locale, { day: "numeric", month: "short" });
  const start = since ? new Date(since).toLocaleDateString(locale, { month: "long", year: "numeric" }) : "";
  const content: CardContent = look
    ? {
        title: name,
        sub: t("ny.my2026"),
        stats: [
          [year.count.toLocaleString(locale), t("ny.sales")],
          [year.confirmed.toLocaleString(locale), t("ny.confirmed")],
          [day ?? "", t("ny.best")],
          [`${score}/1000`, t("ny.score")],
        ],
        line: withAmount ? [t("ny.total"), money.label(year.total)] : null,
        builtOn: t("ny.built"),
        dark: true,
      }
    : { title: t("ny.my2027"), sub: t("ny.promise"), stats: [], line: [name, [city, start && t("ny.since", { date: start })].filter(Boolean).join(", ")], builtOn: t("ny.built"), dark: false };

  // Drawn ahead of the tap, because a phone only opens its share sheet right away.
  const drawing = JSON.stringify(content);
  useEffect(() => {
    if (!show || !ready) return;
    let stale = false;
    let url = "";
    setPic(null);
    setError(null);
    drawCard(JSON.parse(drawing))
      .then((blob) => {
        if (stale) return;
        url = URL.createObjectURL(blob);
        setPic({ file: new File([blob], "my-veriga-card.jpg", { type: "image/jpeg" }), url });
      })
      .catch((e) => !stale && setError(e));
    return () => {
      stale = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [drawing, show, ready]);

  if (!show) return null;

  const words = `${look ? t("ny.shareLook", { n: year.count.toLocaleString(locale), c: year.confirmed.toLocaleString(locale) }) : t("ny.shareStart")} ${joinLink(shop)}`;
  const canSend = Boolean(pic && typeof navigator.canShare === "function" && navigator.canShare({ files: [pic.file] }));

  function save() {
    const a = document.createElement("a");
    a.href = pic!.url;
    a.download = pic!.file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function share() {
    setError(null);
    try {
      await navigator.share({ files: [pic!.file], text: words });
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") setError(new Error(t("ny.noShare")));
    }
  }

  function hide() {
    try {
      localStorage.setItem(HIDDEN, shop);
    } catch {
      // Private browsing: it comes back next time.
    }
    setShow(false);
  }

  return (
    <Card>
      <div className="flex gap-4 sm:gap-6">
        {pic ? (
          <a href={pic.url} target="_blank" rel="noreferrer" className="w-28 shrink-0 sm:w-44" aria-label={t("ny.open")}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={pic.url} alt={look ? t("ny.my2026") : t("ny.my2027")} className="w-full rounded-xl shadow-card" />
          </a>
        ) : (
          <div className="skeleton aspect-[4/5] w-28 shrink-0 rounded-xl sm:w-44" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h2 className="text-lg font-semibold">{t("ny.hello")}</h2>
            <button onClick={hide} className="-mt-1 shrink-0 p-1 text-sm text-ink-400 hover:text-ink-600">
              {t("ny.hide")}
            </button>
          </div>
          <p className="mt-1 text-sm text-ink-500">{t(look ? "ny.lookBody" : "ny.startBody")}</p>
          {look && (
            <label className="mt-3 flex items-center gap-2 text-sm text-ink-700">
              <input type="checkbox" checked={withAmount} onChange={(e) => setWithAmount(e.target.checked)} className="h-4 w-4 accent-violet-600" />
              {t("ny.showAmount")}
            </label>
          )}
          {secret.locked && (
            <button onClick={secret.open} disabled={secret.loading} className="link mt-3 text-left text-sm">
              {t("ny.unlock")}
            </button>
          )}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {canSend ? (
          <Button onClick={() => void share()}>{t("ny.share")}</Button>
        ) : (
          <WhatsAppButton
            onClick={() => {
              if (pic) save();
              openWhatsApp(words);
            }}
          >
            {t("ny.whatsapp")}
          </WhatsAppButton>
        )}
        <Button variant="secondary" disabled={!pic} onClick={save}>
          {t("ny.save")}
        </Button>
      </div>
      <p className="mt-3 text-xs text-ink-500">{t("ny.linkNote")}</p>
      <ErrorText error={error} />
    </Card>
  );
}

/// How much the owner wants to sell this month, and how far they are.
export function GoalCard({ shop, sales, ready, secret }: { shop: string; sales: AnySale[]; ready: boolean; secret: Private }) {
  const { t, locale } = useLang();
  const { currency } = useMoney();
  const rates = useFx().data?.rates;
  const [goal, setGoal] = useState<Goal | null>(null);
  const [typed, setTyped] = useState("");
  const [editing, setEditing] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setGoal(readGoal(shop));
    setLoaded(true);
  }, [shop]);
  if (!loaded) return null;

  const now = new Date();
  const raw = now.toLocaleDateString(locale, { month: "long" });
  const month = locale ? raw : raw.charAt(0).toUpperCase() + raw.slice(1);
  const current = goal?.month === monthOf(now) ? goal : null;
  const show = (n: number) => formatTyped({ currency: current!.currency, amount: current!.currency === "USD" ? n : Math.ceil(n) });

  if (!current || editing) {
    const unit = editing && current ? current.currency : currency;
    const amount = Number(typed);
    const last = !current && goal ? formatTyped(goal) : null;
    return (
      <Card>
        <h2 className="font-semibold">{t("go.ask", { month })}</h2>
        <p className="mt-1 text-sm text-ink-500">{last ? t("go.last", { amount: last }) : t("go.askBody")}</p>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!(amount > 0)) return;
            const next = { month: monthOf(now), currency: unit, amount };
            saveGoal(shop, next);
            setGoal(next);
            setEditing(false);
            setTyped("");
          }}
        >
          <div className="relative min-w-0 flex-1 sm:max-w-xs">
            <span className="pointer-events-none absolute inset-y-0 left-3.5 grid place-items-center text-ink-500">{symbolFor(unit)}</span>
            <input value={typed ? groupTyped(typed, unit) : ""} onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 12))} inputMode="numeric" aria-label={t("go.ask", { month })} className="input" style={{ paddingLeft: `${1.4 + symbolFor(unit).length * 0.65}rem` }} />
          </div>
          <Button type="submit" disabled={!(amount > 0)}>
            {t("go.set")}
          </Button>
        </form>
      </Card>
    );
  }

  const rate = current.currency === "USD" ? 1 : rates?.[current.currency];
  const p = ready && rate ? goalProgress(current, sales, rate, now) : null;
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-sm text-ink-500">{t("go.title", { month })}</div>
          <div className="mt-1 font-display text-3xl font-bold tabular-nums">{formatTyped(current)}</div>
        </div>
        <button
          onClick={() => {
            setTyped(String(Math.round(current.amount)));
            setEditing(true);
          }}
          className="link text-sm"
        >
          {t("go.change")}
        </button>
      </div>
      {p ? (
        <>
          <div className="mb-2 mt-4 flex items-baseline justify-between gap-3 text-sm">
            <span className="font-semibold">{t("go.sold", { amount: show(p.sold) })}</span>
            <span className="font-semibold text-mint-600">{p.percent}%</span>
          </div>
          <Progress value={p.sold} max={current.amount} tone="mint" />
          <p className="mt-3 text-sm text-ink-600">
            {p.done ? t("go.done") : p.days === 1 ? t("go.lastDay", { left: show(p.left) }) : t("go.left", { left: show(p.left), days: p.days, perDay: show(p.perDay) })}
          </p>
        </>
      ) : (
        <div className="skeleton mt-4 h-10 rounded-xl" />
      )}
      {secret.locked && (
        <button onClick={secret.open} disabled={secret.loading} className="link mt-2 text-left text-sm">
          {t("ny.unlock")}
        </button>
      )}
      <p className="mt-2 text-xs text-ink-400">{t("go.private")}</p>
    </Card>
  );
}
