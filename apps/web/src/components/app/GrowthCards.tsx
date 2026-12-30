"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { fetchReward, fetchReferrals, fetchPushKey, type SaleRecord } from "@/lib/api";
import { postAction, type ActionSigner } from "@/lib/appActions";
import { API_BASE } from "@/lib/config";
import { backupSavedAt } from "@/lib/backup";
import { useSafe } from "@/lib/safe";
import { joinLink, shareText } from "@/lib/share";
import { Card, Button, ErrorText } from "@/components/ui";
import { WhatsAppButton } from "@/components/WhatsAppIcon";

/// Loyalty: "every Nth visit gets X". Customers see their progress right after
/// they confirm a sale, which gives them a reason to come back to this shop.
export function RewardCard({ shop, signer }: { shop: string; signer: ActionSigner }) {
  const current = useQuery({ queryKey: ["reward", shop], queryFn: () => fetchReward(shop) });
  const [everyN, setEveryN] = useState(5);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (current.data) {
      setEveryN(current.data.everyN);
      setText(current.data.text);
    }
  }, [current.data]);

  async function save(off = false) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await postAction("/growth/reward", signer, "reward.set", off ? { everyN: 0 } : { everyN, text: text.trim() });
      await current.refetch();
      if (off) setText("");
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="font-semibold">Reward loyal customers</h2>
      <p className="mt-1 text-sm text-ink-500">
        After each sale, your customer sees how many visits they have made and how close they are to the reward. When they reach it, their phone shows it to you.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-[140px_1fr]">
        <label className="text-sm text-ink-600">
          Every
          <select value={everyN} onChange={(e) => setEveryN(Number(e.target.value))} className="input mt-1">
            {[3, 4, 5, 6, 8, 10, 12, 15, 20].map((n) => (
              <option key={n} value={n}>
                {n}th visit
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm text-ink-600">
          The customer gets
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={80} placeholder="e.g. 10% off, or a free drink" className="input mt-1" />
        </label>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button loading={busy} disabled={text.trim().length < 2} onClick={() => save()}>
          {current.data ? "Update reward" : "Turn on reward"}
        </Button>
        {current.data && (
          <Button variant="ghost" disabled={busy} onClick={() => save(true)}>
            Turn off
          </Button>
        )}
        {saved && <span className="text-sm text-mint-600">Saved</span>}
      </div>
      <ErrorText error={error} />
    </Card>
  );
}

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/// Sale alerts on this phone, so the owner knows about every sale even when a
/// worker is minding the shop.
export function AlertsCard({ signer }: { signer: ActionSigner }) {
  const key = useQuery({ queryKey: ["pushKey"], queryFn: fetchPushKey, staleTime: 3_600_000 });
  const [state, setState] = useState<"unknown" | "on" | "off" | "unsupported" | "blocked">("unknown");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setState("unsupported");
      return;
    }
    if (Notification.permission === "denied") {
      setState("blocked");
      return;
    }
    navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then((s) => setState(s ? "on" : "off")).catch(() => setState("off"));
  }, []);

  async function turnOn() {
    setBusy(true);
    setError(null);
    try {
      if (!key.data?.publicKey) throw new Error("Alerts aren't available yet.");
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setState(perm === "denied" ? "blocked" : "off");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key.data.publicKey) });
      const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
      await postAction("/growth/push/subscribe", signer, "push.subscribe", { endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth });
      setState("on");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch(`${API_BASE}/growth/push/unsubscribe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => undefined);
        await sub.unsubscribe();
      }
      setState("off");
    } finally {
      setBusy(false);
    }
  }

  if (key.data && !key.data.enabled) return null;

  return (
    <Card>
      <h2 className="font-semibold">Sale alerts on this phone 🔔</h2>
      <p className="mt-1 text-sm text-ink-500">Get a notification the moment a customer confirms a sale, even when you are away from the shop.</p>
      <div className="mt-4">
        {state === "on" && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium text-mint-600">Alerts are on for this phone</span>
            <Button variant="ghost" loading={busy} onClick={turnOff}>
              Turn off
            </Button>
          </div>
        )}
        {state === "off" && (
          <Button loading={busy} onClick={turnOn}>
            Turn on sale alerts
          </Button>
        )}
        {state === "blocked" && <p className="text-sm text-amber-700">Notifications are blocked for Veriga in this browser. Allow them in the browser&apos;s site settings, then come back.</p>}
        {state === "unsupported" && (
          <p className="text-sm text-ink-500">This browser can&apos;t show alerts. On iPhone, add Veriga to your home screen first (Share, then Add to Home Screen).</p>
        )}
      </div>
      <ErrorText error={error} />
    </Card>
  );
}

/// Shops this shop brought in, plus the invite link to bring more.
export function ReferralCard({ shop, name }: { shop: string; name: string }) {
  const refs = useQuery({ queryKey: ["referrals", shop], queryFn: () => fetchReferrals(shop) });
  const link = joinLink(shop);
  const n = refs.data?.length ?? 0;
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Shops you brought in</h2>
          <p className="mt-1 text-sm text-ink-500">Every customer who confirms a sale with you sees an invite to start their own shop. You can also send your link to other traders.</p>
        </div>
        <div className="font-display text-3xl font-extrabold tabular-nums">{n}</div>
      </div>
      {n > 0 && (
        <ul className="mt-4 divide-y divide-ink-100 text-sm">
          {refs.data!.slice(0, 6).map((r) => (
            <li key={r.wallet} className="flex items-center justify-between py-2">
              <span className="truncate font-medium">{r.name}</span>
              <span className="text-ink-500">{r.sales} sales</span>
            </li>
          ))}
        </ul>
      )}
      <WhatsAppButton
        className="mt-4 w-full sm:w-auto"
        onClick={() => shareText(`I use Veriga to record my shop's sales, so my staff can't erase them and my sales build my credit. It's free. Start yours here (from ${name}):`, link)}
      >
        Invite a trader
      </WhatsAppButton>
    </Card>
  );
}

/// From the first sale the shop has something to lose, so nudge a backup.
export function BackupNudge({ sales, signer }: { sales: number; signer: ActionSigner & { mode: "wallet" | "device" | null } }) {
  const [onPhone, setOnPhone] = useState(true);
  useEffect(() => setOnPhone(Boolean(signer.address && backupSavedAt(signer.address))), [signer.address]);
  const safe = useSafe(signer, !onPhone);
  if (signer.mode !== "device" || onPhone || !safe.data || safe.data.backupAt || sales < 1) return null;
  return (
    <a href="/dashboard/backup" className="flex items-center justify-between gap-3 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
      <span>
        <b>Back up your shop.</b> You have {sales} {sales === 1 ? "sale" : "sales"} on record. If this phone is lost, a backup brings your shop back in one minute.
      </span>
      <span className="shrink-0 font-semibold">Back up ›</span>
    </a>
  );
}

/// A shop that used to sell regularly and has gone quiet gets a gentle nudge,
/// with a one-tap message ready to send to its own customers on WhatsApp.
/// Veriga has no phone numbers to message directly, so this is the owner's
/// own outreach, just made one tap instead of a blank chat box.
const QUIET_AFTER_DAYS = 5;
const QUIET_MIN_SALES = 3;

export function QuietShopNudge({ sales, name }: { sales: Pick<SaleRecord, "timestamp">[]; name: string }) {
  const last = sales.reduce<number | null>((acc, s) => {
    const t = new Date(s.timestamp).getTime();
    return acc === null || t > acc ? t : acc;
  }, null);
  if (last === null || sales.length < QUIET_MIN_SALES) return null;
  const days = Math.floor((Date.now() - last) / 86_400_000);
  if (days < QUIET_AFTER_DAYS) return null;

  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-violet-50 p-4 text-sm text-violet-900 ring-1 ring-violet-200 sm:flex-row sm:items-center sm:justify-between">
      <span>
        <b>It&apos;s been {days} days since your last recorded sale.</b> A quick message to your regulars can bring them back in.
      </span>
      <WhatsAppButton
        className="shrink-0"
        onClick={() => shareText(`Still open and still recording every sale on Veriga at ${name}. Come through today!`)}
      >
        Remind your customers
      </WhatsAppButton>
    </div>
  );
}
