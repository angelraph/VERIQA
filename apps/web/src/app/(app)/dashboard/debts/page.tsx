"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { useShop, ShopGate } from "@/components/app/useShop";
import { postAction, randomId, signAction } from "@/lib/appActions";
import { API_BASE } from "@/lib/config";
import type { DebtRecord } from "@/lib/api";
import { useMoney, useFx, useCurrency, formatTyped, timeAgo } from "@/lib/money";
import { shareText, siteOrigin } from "@/lib/share";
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
  const money = useMoney();
  const fx = useFx();
  const [currency] = useCurrency();
  // What is owed never changes: it stays in the currency it was written in.
  const fmt = (d: DebtRecord) => formatTyped({ currency: d.currency, amount: d.total });

  const list = useQuery({
    queryKey: ["debts", id.address],
    enabled: Boolean(id.address),
    queryFn: async () => {
      const body = await signAction(id, "debt.list", {});
      const res = await fetch(`${API_BASE}/growth/debts/list`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Couldn't load your debt book.");
      return ((await res.json()) as { debts: DebtRecord[] }).debts;
    },
    refetchInterval: 30_000,
  });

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
        amount: units.toString(),
        local: { currency, amount: Number(amount) },
        customerLabel: who.trim(),
        note: note.trim(),
      });
      setJustMade(debt);
      setWho("");
      setAmount("");
      setNote("");
      list.refetch();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  const act = async (d: DebtRecord, what: "pay" | "cancel", extra: object = {}) => {
    try {
      await postAction(`/growth/debts/${d.id}/${what}`, id, `debt.${what}`, { id: d.id, ...extra });
    } finally {
      // Even after an error: it may have been saved and only the answer lost.
      await list.refetch();
    }
  };

  const open = (list.data ?? []).filter((d) => !d.settledAt && !d.cancelledAt);
  const closed = (list.data ?? []).filter((d) => d.settledAt || d.cancelledAt);
  const owed = open.reduce((s, d) => s + money.of({ amountUSD: d.balanceUSD, local: d.local && { currency: d.currency, amount: d.balance } }), 0);

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">Debt book</h1>
        <p className="mt-1 text-ink-500">Who took goods and will pay later. The customer can confirm it on their own phone, so nobody argues about it afterwards. They can pay in parts.</p>
      </div>

      <Card className="bg-brand-soft">
        <div className="text-sm text-ink-500">Still owed to you</div>
        <div className="mt-1 font-display text-4xl font-extrabold tabular-nums">{money.label(owed)}</div>
        <div className="mt-1 text-sm text-ink-600">
          {open.length} {open.length === 1 ? "person" : "people"}
        </div>
      </Card>

      <Card>
        <h2 className="font-semibold">Write down a new debt</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <label className="text-sm text-ink-600">
            Customer name
            <input value={who} onChange={(e) => setWho(e.target.value)} maxLength={40} placeholder="e.g. Mama Chidi" className="input mt-1" />
          </label>
          <label className="text-sm text-ink-600">
            Amount ({currency})
            <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" placeholder="0" className="input mt-1" />
          </label>
          <label className="text-sm text-ink-600">
            What for (optional)
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="e.g. 2 bags of rice" className="input mt-1" />
          </label>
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
              <div className="font-semibold text-ink-900">Saved. Ask the customer to confirm it.</div>
              <p className="mt-1">They scan this with their phone camera and tap one button. No app and no account.</p>
              <WhatsAppButton
                className="mt-3"
                onClick={() =>
                  shareText(`${m.profile.name}: please confirm you owe ${fmt(justMade)}${justMade.note ? ` for ${justMade.note}` : ""}. One tap, no app needed:`, debtLink(justMade.id))
                }
              >
                Send to customer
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
          <div className="border-t border-ink-100 p-6 text-sm text-ink-500">Nobody owes you right now.</div>
        ) : (
          <ul className="divide-y divide-ink-100 border-t border-ink-100">
            {open.map((d) => (
              <DebtRow
                key={d.id}
                d={d}
                onPay={(payId, amount) => act(d, "pay", { payId, amount })}
                onCancel={() => act(d, "cancel")}
                onResend={() => shareText(`Please confirm you owe ${formatTyped({ currency: d.currency, amount: d.balance })} at ${m.profile.name}:`, debtLink(d.id))}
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
                  {d.customerLabel || "Customer"}
                  {d.note ? `, ${d.note}` : ""}
                </span>
                <span className="tabular-nums">
                  {fmt(d)}, {d.cancelledAt ? "cancelled" : "paid"} {timeAgo((d.cancelledAt ?? d.settledAt)!)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <p className="text-xs text-ink-400">
        The debt book is private to your shop. It is kept by Veriga, not on QIE, until it is paid. When the customer pays, record it as a normal sale so it counts toward your
        trust score.
      </p>
    </div>
  );
}
