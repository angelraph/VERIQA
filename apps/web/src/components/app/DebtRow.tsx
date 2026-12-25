"use client";

import { useRef, useState } from "react";
import type { DebtRecord } from "@/lib/api";
import { randomId } from "@/lib/appActions";
import { formatTyped, timeAgo } from "@/lib/money";
import { Badge, Button, ErrorText } from "@/components/ui";

/// One open debt: what is left, who confirmed it, and the two things a shop can
/// do about it. Record money it received, or cancel a mistake.
export function DebtRow({
  d,
  onPay,
  onCancel,
  onResend,
}: {
  d: DebtRecord;
  onPay: (payId: string, amount: number) => Promise<void>;
  onCancel: () => Promise<void>;
  onResend: () => void;
}) {
  const [open, setOpen] = useState<"pay" | "cancel" | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // The same payment keeps its id when a bad network makes the shop tap again,
  // so it can't be counted twice, even if the balance has refreshed since.
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const show = (n: number) => formatTyped({ currency: d.currency, amount: n });
  const name = d.customerLabel || "Customer";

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
    setAmount(String(d.balance));
    setOpen(open === what ? null : what);
  }

  const n = Number(amount);
  const tooMuch = n > d.balance;

  return (
    <li className="px-5 py-3 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 font-medium">
            {name} {d.confirmedAt ? <Badge tone="mint">Confirmed by customer</Badge> : <Badge>Not confirmed</Badge>}
          </div>
          <div className="text-xs text-ink-500">
            {d.note ? `${d.note}, ` : ""}
            {timeAgo(d.createdAt)}
          </div>
        </div>
        <div className="text-right">
          <div className="font-semibold tabular-nums">{show(d.balance)}</div>
          {d.paid > 0 && (
            <div className="text-xs tabular-nums text-ink-500">
              {show(d.paid)} of {show(d.total)} paid
            </div>
          )}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
        <Button variant="secondary" onClick={() => toggle("pay")}>
          They paid
        </Button>
        {!d.confirmedAt && (
          <button className="py-2 text-violet-700 underline" onClick={onResend}>
            Resend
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
            How much did they pay? ({d.currency})
            <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" className="input mt-1" />
          </label>
          <p className="mt-2 text-sm text-ink-500">
            {tooMuch ? `They only owe ${show(d.balance)}.` : n === d.balance ? "This clears the whole debt." : n > 0 ? `${show(Math.round((d.balance - n) * 100) / 100)} will be left.` : "Type the amount."}
          </p>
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
              ? `${name} asked to cancel this debt. If you agree, they won't owe you for it.`
              : `${name} already confirmed this debt, so they must agree before it is cancelled. We'll ask them on their link.`}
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
