"use client";

import { useRef, useState } from "react";
import type { DebtRecord } from "@/lib/api";
import { randomId } from "@/lib/appActions";
import { dueDate, isLate } from "@/lib/debtText";
import { formatTyped, timeAgo } from "@/lib/money";
import { Badge, Button, ErrorText } from "@/components/ui";
import { WhatsAppIcon } from "@/components/WhatsAppIcon";

/// One open debt, either way: what is left, who confirmed it, and what the shop
/// can do about it. Money a customer brings counts at once. Money the shop
/// sends a supplier waits until the supplier says it arrived.
export function DebtRow({
  d,
  onPay,
  onTakeBack,
  onCancel,
  onResend,
  onRemind,
}: {
  d: DebtRecord;
  onPay: (payId: string, amount: number) => Promise<void>;
  onTakeBack: (payId: string) => Promise<void>;
  onCancel: () => Promise<void>;
  onResend: () => void;
  onRemind: () => void;
}) {
  const [open, setOpen] = useState<"pay" | "cancel" | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // The same payment keeps its id when a bad network makes the shop tap again,
  // so it can't be counted twice, even if the balance has refreshed since.
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const show = (n: number) => formatTyped({ currency: d.currency, amount: n });
  const supplier = d.direction === "supplier";
  const name = d.customerLabel || (supplier ? "Supplier" : "Customer");
  const canPay = Math.round((d.payNow - d.waiting) * 100) / 100;
  const discount = d.rebate?.state === "open" ? d.rebate.amount : 0;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      attempt.current = null;
      setOpen(null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function pay() {
    const n = Number(amount);
    const key = String(n);
    if (attempt.current?.key !== key) attempt.current = { key, id: randomId() };
    const payId = attempt.current.id;
    return run(() => onPay(payId, n));
  }

  function toggle(what: "pay" | "cancel") {
    setError(null);
    attempt.current = null;
    setAmount(String(canPay));
    setOpen(open === what ? null : what);
  }

  const n = Number(amount);
  const tooMuch = n > canPay;
  const left = Math.round((canPay + discount - n) * 100) / 100;

  return (
    <li className="px-5 py-3 sm:px-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
            {name}
            {d.confirmedAt ? <Badge tone="mint">Confirmed by {supplier ? "supplier" : "customer"}</Badge> : d.disputedAt ? <Badge tone="rose">Says it isn&apos;t right</Badge> : <Badge>Not confirmed</Badge>}
            {isLate(d) && <Badge tone="amber">Late</Badge>}
          </div>
          <div className="text-xs text-ink-500">
            {d.note ? `${d.note}, ` : ""}
            {timeAgo(d.createdAt)}
            {d.dueAt ? `, due ${dueDate(d.dueAt)}` : ""}
          </div>
          {discount > 0 && <div className="mt-0.5 text-xs font-medium text-mint-700">{show(discount)} off if all is paid by then</div>}
        </div>
        <div className="shrink-0 text-right">
          <div className="font-semibold tabular-nums">{show(d.balance)}</div>
          {d.paid > 0 && (
            <div className="text-xs tabular-nums text-ink-500">
              {show(d.paid)} of {show(d.total)} paid
            </div>
          )}
        </div>
      </div>

      {d.payments
        .filter((p) => p.state === "waiting")
        .map((p) => (
          <div key={p.id} className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <span>You paid {show(p.amount)}. Waiting for {name} to confirm.</span>
            <button className="py-1 underline" disabled={busy} onClick={() => run(() => onTakeBack(p.id))}>
              Remove
            </button>
          </div>
        ))}

      <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
        {canPay > 0 && (
          <Button variant="secondary" onClick={() => toggle("pay")}>
            {supplier ? "I paid them" : "They paid"}
          </Button>
        )}
        {!supplier && !d.disputedAt && !d.cancelAskedBy && (
          <button className="flex items-center gap-1.5 py-2 font-medium text-[#128C4A] underline" onClick={onRemind}>
            <WhatsAppIcon className="h-4 w-4" /> Remind
          </button>
        )}
        {(!d.confirmedAt || d.waiting > 0) && (
          <button className="py-2 text-violet-700 underline" onClick={onResend}>
            {d.confirmedAt ? "Ask to confirm" : "Resend"}
          </button>
        )}
        {d.cancelAskedBy === "shop" ? (
          <span className="text-ink-500">Waiting for {name} to agree to cancel</span>
        ) : (
          <button className="py-2 text-ink-500 underline" onClick={() => toggle("cancel")}>
            {d.cancelAskedBy === "customer" ? "They asked to cancel" : "Cancel"}
          </button>
        )}
      </div>

      {open === "pay" && (
        <div className="mt-3 rounded-2xl bg-canvas p-4 ring-1 ring-ink-200">
          <label className="text-sm text-ink-600">
            {supplier ? "How much did you pay them?" : "How much did they pay?"} ({d.currency})
            <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" className="input mt-1" />
          </label>
          <p className="mt-2 text-sm text-ink-500">
            {tooMuch ? `${supplier ? "You only owe" : "They only owe"} ${show(canPay)}${discount ? " with the discount" : ""}.` : n === canPay ? `This clears the whole debt.${discount ? ` ${show(discount)} is taken off for paying on time.` : ""}` : n > 0 ? `${show(left)} will be left.` : "Type the amount."}
            {supplier && !tooMuch && n > 0 ? " It counts once they confirm it." : ""}
          </p>
          {!supplier && (
            <p className="mt-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Paid by transfer? Check your own bank app first. Alerts and screenshots can be fake.</p>
          )}
          <Button className="mt-3" loading={busy} disabled={!(n > 0) || tooMuch} onClick={pay}>
            Save payment
          </Button>
        </div>
      )}
      {open === "cancel" && (
        <div className="mt-3 rounded-2xl bg-canvas p-4 text-sm text-ink-600 ring-1 ring-ink-200">
          {!d.confirmedAt
            ? "Cancel this debt? Use this for a mistake. It stays in your history as cancelled."
            : d.cancelAskedBy === "customer"
              ? `${name} asked to cancel this debt. If you agree, nothing is owed on it.`
              : `${name} already confirmed this debt, so they must agree before it is cancelled. They'll see it when they open their link.`}
          <div className="mt-3 flex gap-2">
            <Button variant="secondary" loading={busy} onClick={() => run(onCancel)}>
              {!d.confirmedAt || d.cancelAskedBy === "customer" ? "Yes, cancel it" : "Ask to cancel"}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(null)}>
              Keep it
            </Button>
          </div>
        </div>
      )}
      <ErrorText error={error} />
    </li>
  );
}
