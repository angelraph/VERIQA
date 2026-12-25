"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { useShop, ShopGate } from "@/components/app/useShop";
import { postAction, randomId } from "@/lib/appActions";
import { debtsCsv, isLate, reminderText, saveFile } from "@/lib/debtText";
import { useLang } from "@/lib/i18n";
import type { DebtRecord } from "@/lib/api";
import { useMoney, useFx, useCurrency, formatTyped, timeAgo } from "@/lib/money";
import { openWhatsApp, shareText, siteOrigin } from "@/lib/share";
import { Card, Button, ErrorText } from "@/components/ui";
import { DebtRow } from "@/components/app/DebtRow";
import { WhatsAppButton } from "@/components/WhatsAppIcon";

export default function DebtsPage() {
  return (
    <ShopGate>
      <Debts />
    </ShopGate>
  );
}

const debtLink = (id: string) => `${siteOrigin()}/d#${id}`;

function Debts() {
  const { id, m } = useShop();
  const { t } = useLang();
  const money = useMoney();
  const fx = useFx();
  const [currency] = useCurrency();
  // What is owed never changes: it stays in the currency it was written in.
  const fmt = (d: DebtRecord) => formatTyped({ currency: d.currency, amount: d.total });

  const getPage = (page: number) => postAction<{ debts: DebtRecord[]; more: boolean }>("/growth/debts/list", id, "debt.list", { all: true, page });
  const list = useQuery({
    queryKey: ["debts", id.address],
    enabled: Boolean(id.address),
    queryFn: () => getPage(0).then((r) => r.debts),
    refetchInterval: 30_000,
  });

  const [tab, setTab] = useState<DebtRecord["direction"]>("customer");
  const supplier = tab === "supplier";
  const [due, setDue] = useState("");
  const [off, setOff] = useState("");
  const [paidNow, setPaidNow] = useState("");
  const [who, setWho] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [justMade, setJustMade] = useState<DebtRecord | null>(null);

  // The typed amount is what is owed. The dollar value is kept beside it.
  const rate = currency === "USD" ? 1 : fx.data?.rates?.[currency];
  const usd = rate ? Number(amount) / rate : NaN;

  async function create() {
    setError(null);
    setBusy("create");
    try {
      if (!Number.isFinite(usd) || usd <= 0) throw new Error("Type the amount owed.");
      const units = BigInt(Math.round(usd * 1e6));
      const { debt } = await postAction<{ debt: DebtRecord }>("/growth/debts", id, "debt.create", {
        id: randomId(),
        direction: tab,
        // The whole of the chosen day still counts as on time.
        dueAt: due ? new Date(`${due}T23:59:59`).toISOString() : undefined,
        rebate: !supplier && due && Number(off) > 0 ? Number(off) : undefined,
        paidNow: supplier && Number(paidNow) > 0 ? Number(paidNow) : undefined,
        amount: units.toString(),
        local: { currency, amount: Number(amount) },
        customerLabel: who.trim(),
        note: note.trim(),
      });
      setJustMade(debt);
      setWho("");
      setAmount("");
      setNote("");
      setDue("");
      setOff("");
      setPaidNow("");
      list.refetch();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  async function download() {
    setError(null);
    setBusy("download");
    try {
      const all: DebtRecord[] = [];
      for (let page = 0, more = true; more; page++) {
        const r = await getPage(page);
        all.push(...r.debts);
        more = r.more;
      }
      saveFile(`veriga-debt-book-${new Date().toLocaleDateString("en-CA")}.csv`, debtsCsv(all));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  const act = async (d: DebtRecord, what: "pay" | "cancel" | "refuse", extra: object = {}) => {
    try {
      await postAction(`/growth/debts/${d.id}/${what}`, id, `debt.${what}`, { id: d.id, ...extra });
    } finally {
      // Even after an error: it may have been saved and only the answer lost.
      await list.refetch();
    }
  };

  const mine = (list.data ?? []).filter((d) => d.direction === tab);
  // Late ones first, the longest overdue at the top.
  const open = mine.filter((d) => !d.settledAt && !d.cancelledAt).sort((a, b) => Number(isLate(b)) - Number(isLate(a)) || (isLate(a) ? a.dueAt!.localeCompare(b.dueAt!) : 0));
  const closed = mine.filter((d) => d.settledAt || d.cancelledAt);
  const askFor = (d: DebtRecord) => {
    const amount = formatTyped({ currency: d.currency, amount: d.balance });
    return d.direction === "supplier"
      ? d.confirmedAt
        ? `${m.profile.name} says it paid you ${formatTyped({ currency: d.currency, amount: d.waiting })}. Please confirm you received it:`
        : `${m.profile.name} wrote down what it owes you. Please check it and confirm:`
      : `Please confirm you owe ${amount} at ${m.profile.name}:`;
  };
  const owed = open.reduce((s, d) => s + money.of({ amountUSD: d.balanceUSD, local: d.local && { currency: d.currency, amount: d.balance } }), 0);

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">Debt book</h1>
        <p className="mt-1 text-ink-500">
          {supplier
            ? "Goods you took and will pay for later. Your supplier confirms the record and every payment on their own phone, so you both have the same balance."
            : "Who took goods and will pay later. The customer can confirm it on their own phone, so nobody argues about it afterwards. They can pay in parts."}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-1 rounded-full bg-white p-1 ring-1 ring-ink-200" role="group" aria-label="Which debts">
        {(["customer", "supplier"] as const).map((k) => (
          <button
            key={k}
            aria-pressed={tab === k}
            onClick={() => {
              setTab(k);
              setJustMade(null);
              setError(null);
            }}
            className={`rounded-full py-2.5 text-sm font-semibold ${tab === k ? "bg-ink-900 text-white" : "text-ink-600"}`}
          >
            {k === "customer" ? "They owe me" : "I owe"}
          </button>
        ))}
      </div>

      <Card className="bg-brand-soft">
        <div className="text-sm text-ink-500">{supplier ? "You still owe" : "Still owed to you"}</div>
        <div className="mt-1 font-display text-4xl font-extrabold tabular-nums">{money.label(owed)}</div>
        <div className="mt-1 text-sm text-ink-600">
          {open.length} {open.length === 1 ? "debt" : "debts"}
        </div>
      </Card>

      <Card>
        <h2 className="font-semibold">{supplier ? "Write down what you owe" : "Write down a new debt"}</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <label className="text-sm text-ink-600">
            {supplier ? "Supplier name" : "Customer name"}
            <input value={who} onChange={(e) => setWho(e.target.value)} maxLength={40} placeholder={supplier ? "e.g. Emeka Wholesale" : "e.g. Mama Chidi"} className="input mt-1" />
          </label>
          <label className="text-sm text-ink-600">
            {supplier ? "Total" : "Amount"} ({currency})
            <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" placeholder="0" className="input mt-1" />
          </label>
          <label className="text-sm text-ink-600">
            What for (optional)
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder={supplier ? "e.g. 10 cartons of milk" : "e.g. 2 bags of rice"} className="input mt-1" />
          </label>
          {supplier && (
            <label className="text-sm text-ink-600">
              Paid already (optional)
              <input value={paidNow} onChange={(e) => setPaidNow(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" placeholder="0" className="input mt-1" />
            </label>
          )}
          <label className="text-sm text-ink-600">
            Pay by (optional)
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="input mt-1" />
          </label>
          {!supplier && due && (
            <label className="text-sm text-ink-600">
              Discount if paid by then (optional)
              <input value={off} onChange={(e) => setOff(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" placeholder="e.g. 500" className="input mt-1" />
            </label>
          )}
        </div>
        <Button className="mt-4" loading={busy === "create"} disabled={!amount || !who.trim()} onClick={create}>
          Save debt
        </Button>
        {justMade && (
          <div className="mt-5 grid gap-4 rounded-2xl bg-canvas p-4 ring-1 ring-ink-200 sm:grid-cols-[auto_1fr] sm:items-center">
            <div className="rounded-xl bg-white p-2">
              <QRCodeSVG value={debtLink(justMade.id)} size={140} />
            </div>
            <div className="text-sm text-ink-600">
              <div className="font-semibold text-ink-900">Saved. Ask the {justMade.direction} to confirm it.</div>
              <p className="mt-1">They scan this with their phone camera and tap one button. No app and no account.</p>
              <WhatsAppButton
                className="mt-3"
                onClick={() =>
                  shareText(
                    justMade.direction === "supplier"
                      ? `${m.profile.name}: please check what we owe you${justMade.note ? ` for ${justMade.note}` : ""} and confirm it. One tap, no app needed:`
                      : `${m.profile.name}: please confirm you owe ${fmt(justMade)}${justMade.note ? ` for ${justMade.note}` : ""}. One tap, no app needed:`,
                    debtLink(justMade.id)
                  )
                }
              >
                Send to {justMade.direction}
              </WhatsAppButton>
            </div>
          </div>
        )}
        <ErrorText error={error} />
      </Card>

      <Card className="!p-0">
        <h2 className="p-5 font-semibold sm:p-6">Owing now</h2>
        {list.isLoading ? (
          <div className="border-t border-ink-100 p-6 text-sm text-ink-500">Loading…</div>
        ) : open.length === 0 ? (
          <div className="border-t border-ink-100 p-6 text-sm text-ink-500">{supplier ? "You don't owe any supplier right now." : "Nobody owes you right now."}</div>
        ) : (
          <ul className="divide-y divide-ink-100 border-t border-ink-100">
            {open.map((d) => (
              <DebtRow
                key={d.id}
                d={d}
                onPay={(payId, amount) => act(d, "pay", { payId, amount })}
                onTakeBack={(payId) => act(d, "refuse", { payId })}
                onCancel={() => act(d, "cancel")}
                onResend={() => shareText(askFor(d), debtLink(d.id))}
                onRemind={() => openWhatsApp(reminderText(d, m.profile.name, debtLink(d.id), t))}
              />
            ))}
          </ul>
        )}
      </Card>

      {closed.length > 0 && (
        <Card className="!p-0">
          <h2 className="p-5 font-semibold sm:p-6">Finished</h2>
          <ul className="divide-y divide-ink-100 border-t border-ink-100 text-sm">
            {closed.slice(0, 30).map((d) => (
              <li key={d.id} className="flex items-center justify-between px-5 py-2.5 text-ink-500 sm:px-6">
                <span>
                  {d.customerLabel || (supplier ? "Supplier" : "Customer")}
                  {d.note ? `, ${d.note}` : ""}
                </span>
                <span className="tabular-nums">
                  {fmt(d)}, {d.cancelledAt ? "cancelled" : "paid"} {timeAgo((d.cancelledAt ?? d.settledAt)!)}
                  {d.rebate?.state === "given" ? `, ${formatTyped({ currency: d.currency, amount: d.rebate.amount })} off` : ""}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {(list.data?.length ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" loading={busy === "download"} onClick={download}>
            Download my debt book
          </Button>
          <span className="text-sm text-ink-500">Both sides, every debt and payment. Opens in Excel or Google Sheets.</span>
        </div>
      )}
      <p className="text-xs text-ink-400">
        {supplier
          ? "Veriga only keeps the record. It never holds or sends money, so pay your supplier the way you normally do."
          : "The debt book is private to your shop. It is kept by Veriga, not on QIE, until it is paid. When the customer pays, record it as a normal sale so it counts toward your trust score."}
      </p>
    </div>
  );
}
