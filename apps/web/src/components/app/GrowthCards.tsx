"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { fetchReward, fetchReferrals, fetchPushKey, type SaleRecord } from "@/lib/api";
import { postAction, type ActionSigner } from "@/lib/appActions";
import { exportDeviceKey } from "@/lib/deviceKey";
import { API_BASE } from "@/lib/config";
import { sealKey, passcodeProblem, restoreLink, staffJoinLink } from "@/lib/backup";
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
export function BackupNudge({ sales, isDevice }: { sales: number; isDevice: boolean }) {
  const [backedUp, setBackedUp] = useState(true);
  useEffect(() => {
    try {
      setBackedUp(Boolean(localStorage.getItem("veriga.backedUpAt")));
    } catch {
      setBackedUp(true);
    }
  }, []);
  if (!isDevice || backedUp || sales < 1) return null;
  return (
    <a href="/dashboard/settings#backup" className="flex items-center justify-between gap-3 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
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

export function QuietShopNudge({ sales, name }: { sales: SaleRecord[]; name: string }) {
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

/// Encrypted backup: a passcode seals the shop key, shown as a QR another
/// phone can scan to take over the shop, plus a file to keep.
export function BackupCard() {
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [blob, setBlob] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const problem = pass ? passcodeProblem(pass) : null;

  async function make() {
    setError(null);
    setBusy(true);
    try {
      const k = exportDeviceKey();
      if (!k) throw new Error("There is no shop key on this phone.");
      setBlob(await sealKey(k, pass));
      try {
        localStorage.setItem("veriga.backedUpAt", new Date().toISOString());
      } catch {
        // ignore
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function download() {
    if (!blob) return;
    const text = `Veriga shop backup\n\nTo restore, open this link on the new phone and type your passcode:\n${restoreLink(blob)}\n\nKeep this file and your passcode in different places.\n`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = "veriga-shop-backup.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <Card>
      <h2 id="backup" className="scroll-mt-24 font-semibold">Back up your shop, or open it on another phone or computer 🔐</h2>
      <p className="mt-1 text-sm text-ink-500">
        Your shop key lives on this phone. One backup does two jobs: it brings your shop back if this phone is lost, and it opens your shop on your own second phone or
        computer, so you can check sales when you are away. It is locked with a passcode only you know, and Veriga never sees it.
      </p>
      {!blob ? (
        <div className="mt-4 grid gap-3 sm:max-w-md">
          <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Choose a passcode (6+ characters)" className="input" autoComplete="new-password" />
          <input type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} placeholder="Type it again" className="input" autoComplete="new-password" />
          {problem && <p className="text-sm text-amber-700">{problem}</p>}
          {pass2 && pass !== pass2 && <p className="text-sm text-amber-700">The two passcodes don&apos;t match.</p>}
          <Button loading={busy} disabled={!pass || Boolean(problem) || pass !== pass2} onClick={make}>
            Make my backup
          </Button>
          <p className="text-xs text-ink-400">A longer passcode is safer. Write it down somewhere other than this phone.</p>
        </div>
      ) : (
        <div className="mt-4 grid gap-4 sm:grid-cols-[auto_1fr] sm:items-start">
          <div className="rounded-2xl bg-white p-3 ring-1 ring-ink-200">
            <QRCodeSVG value={restoreLink(blob)} size={180} />
          </div>
          <div className="space-y-3 text-sm text-ink-600">
            <p>
              <b>On another phone:</b> scan this with its camera, then type your passcode there. This phone keeps working too.
            </p>
            <p>
              <b>On a computer:</b> copy the link, open it there, then type your passcode.
            </p>
            <p>
              <b>Keeping it safe?</b> Download the backup file and keep it somewhere other than this phone, like your email or a memory card.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={download}>Download backup file</Button>
              <Button variant="secondary" onClick={() => void navigator.clipboard?.writeText(restoreLink(blob)).then(() => setCopied(true), () => undefined)}>
                {copied ? "Link copied" : "Copy link"}
              </Button>
              <Button variant="ghost" onClick={() => setBlob(null)}>
                Done
              </Button>
            </div>
            <p className="text-xs text-ink-400">Never send the link and the passcode together. Anyone with both controls your shop. For a sales rep, use &quot;Add a cashier&quot; instead.</p>
          </div>
        </div>
      )}
      <button className="mt-4 text-xs text-ink-400 underline" onClick={() => setShowRaw((v) => !v)}>
        {showRaw ? "Hide raw key" : "Show raw key (for QIE Wallet import)"}
      </button>
      {showRaw && (
        <div className="mt-2 rounded-xl bg-amber-50 p-4 ring-1 ring-amber-200">
          <div className="text-xs font-semibold text-amber-600">Anyone with this key controls your shop. Never share it.</div>
          <div className="mt-2 break-all font-mono text-sm text-ink-900">{exportDeviceKey()}</div>
        </div>
      )}
      <ErrorText error={error} />
    </Card>
  );
}

/// A staff/cashier sign-in. There is no separate on-chain cashier identity, so
/// this shares the shop's own signing key with their phone (the same way
/// BackupCard above does for a new owner phone) but tags that phone as a
/// cashier: the app then shows it only Sell and Today, nothing else.
export function StaffCard() {
  const [name, setName] = useState("");
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const problem = pass ? passcodeProblem(pass) : null;

  async function make() {
    setError(null);
    setBusy(true);
    try {
      const k = exportDeviceKey();
      if (!k) throw new Error("There is no shop key on this phone.");
      const blob = await sealKey(k, pass);
      setLink(staffJoinLink(blob, name));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setLink(null);
    setName("");
    setPass("");
    setPass2("");
  }

  return (
    <Card>
      <h2 className="font-semibold">Add a cashier</h2>
      <p className="mt-1 text-sm text-ink-500">
        Give someone on your team their own phone for ringing up sales, without handing them your settings, statements or key. They sign in once with a code you
        make here and a passcode only the two of you know.
      </p>
      {!link ? (
        <div className="mt-4 grid gap-3 sm:max-w-md">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Their name (e.g. Amaka)" className="input" />
          <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Choose a passcode (6+ characters)" className="input" autoComplete="new-password" />
          <input type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} placeholder="Type it again" className="input" autoComplete="new-password" />
          {problem && <p className="text-sm text-amber-700">{problem}</p>}
          {pass2 && pass !== pass2 && <p className="text-sm text-amber-700">The two passcodes don&apos;t match.</p>}
          <Button loading={busy} disabled={name.trim().length < 2 || !pass || Boolean(problem) || pass !== pass2} onClick={make}>
            Create their sign-in
          </Button>
          <p className="text-xs text-ink-400">
            This shares your shop&apos;s signing key with their phone, so only add someone you trust. There&apos;s no way yet to cut off one cashier&apos;s phone
            without affecting the others, since they share the same key under the hood, so share the link and passcode directly, never in public or in a group chat.
          </p>
        </div>
      ) : (
        <div className="mt-4 grid gap-4 sm:grid-cols-[auto_1fr] sm:items-start">
          <div className="rounded-2xl bg-white p-3 ring-1 ring-ink-200">
            <QRCodeSVG value={link} size={180} />
          </div>
          <div className="space-y-3 text-sm text-ink-600">
            <p>
              Show <b>{name || "them"}</b> this QR to scan, or send the link below. Tell them the passcode out loud, never by text or email.
            </p>
            <div className="break-all rounded-xl bg-canvas p-3 font-mono text-xs text-ink-500">{link}</div>
            <Button variant="ghost" onClick={reset}>
              Add another
            </Button>
          </div>
        </div>
      )}
      <ErrorText error={error} />
    </Card>
  );
}
