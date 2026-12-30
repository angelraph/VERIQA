"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import type { ActionSigner } from "@/lib/appActions";
import { sealKey, openBackup, passcodeProblem, restoreLink, lockFor, markBackupSaved } from "@/lib/backup";
import { exportDeviceKey } from "@/lib/deviceKey";
import { removeFromVeriga, saveWithVeriga, useSafe } from "@/lib/safe";
import { Card, Button, ErrorText } from "@/components/ui";

/// A small page for paper: a customer-proof place to keep the shop's code.
function printSheet(shop: string, svg: string, link: string) {
  const safe = shop.replace(/[&<>"]/g, (x) => `&#${x.charCodeAt(0)};`);
  const f = document.createElement("iframe");
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  f.srcdoc = `<!doctype html><meta charset="utf-8"><title>Veriga backup</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:40px auto;color:#17132b;text-align:center}h1{font-size:26px;margin:0}svg{width:260px;height:260px;margin:24px}ol{text-align:left}p.s{font-size:9px;word-break:break-all;color:#555}</style><h1>Veriga backup</h1><p><b>${safe}</b><br>Printed ${new Date().toLocaleDateString()}</p>${svg}<ol><li>Lost or changed your phone? Scan this code with the new one.</li><li>Type your passcode. Your shop comes back.</li></ol><p>Keep this paper somewhere safe, and don't write the passcode on it.</p><p class="s">${link}</p>`;
  f.onload = () => {
    f.contentWindow?.focus();
    f.contentWindow?.print();
    setTimeout(() => f.remove(), 60_000);
  };
  document.body.appendChild(f);
}

/// Encrypted backup: a passcode seals the shop key. The owner keeps it with
/// Veriga or sends it away, because a backup left on the phone is lost with it.
export function BackupCard({ shop, signer, savedAt, onSaved }: { shop: string; signer: ActionSigner & { mode: "wallet" | "device" | null }; savedAt: Date | null; onSaved: () => void }) {
  const address = signer.address!;
  const client = useQueryClient();
  const safe = useSafe(signer);
  const code = useRef<HTMLDivElement>(null);
  const [lock, setLock] = useState("");
  const [sending, setSending] = useState(false);
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [blob, setBlob] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [canShare, setCanShare] = useState(false);
  const problem = pass ? passcodeProblem(pass) : null;
  const withVeriga = safe.data?.backupAt ? new Date(safe.data.backupAt) : null;
  const last = savedAt ?? withVeriga;
  useEffect(() => setCanShare(typeof navigator.share === "function"), []);

  async function make() {
    setError(null);
    setBusy(true);
    try {
      const k = exportDeviceKey();
      if (!k) throw new Error("There is no shop key on this phone.");
      const made = await sealKey(k, pass);
      // Open it once before showing it, so nobody keeps a backup that doesn't work.
      if ((await openBackup(made, pass)) !== k) throw new Error("The backup didn't open. Try again.");
      setLock(await lockFor(pass, address));
      setBlob(made);
      setSaved(null);
      setPass("");
      setPass2("");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const text = blob
    ? `Veriga backup for ${shop}\nMade on ${new Date().toLocaleDateString()}\n\nLost or changed your phone? Open this link on the new one and type your passcode:\n${restoreLink(blob)}\n\nOr go to ${window.location.origin}/restore and choose this file.\n\nKeep your passcode somewhere else. Never send both to anyone.\n`
    : "";

  function done(how: string) {
    markBackupSaved(address);
    onSaved();
    setSaved(how);
  }

  async function keep() {
    setError(null);
    setSending(true);
    try {
      const { backupAt } = await saveWithVeriga(signer, blob!, lock);
      client.setQueryData(["safe", address], { ...(safe.data ?? { names: null, namesAt: null }), backupAt });
      done("Saved with Veriga. On a new phone, type your shop's name and this passcode.");
    } catch (e) {
      setError(e);
    } finally {
      setSending(false);
    }
  }

  async function forget() {
    if (!window.confirm("Remove the copy Veriga keeps? You will then need your own file, message or paper to bring this shop back.")) return;
    setError(null);
    try {
      await removeFromVeriga(signer);
      client.setQueryData(["safe", address], { ...(safe.data ?? { names: null, namesAt: null }), backupAt: null });
    } catch (e) {
      setError(e);
    }
  }

  async function share() {
    try {
      await navigator.share({ title: `Veriga backup for ${shop}`, text });
      done("Sent. Open that message once to be sure it arrived.");
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") setCanShare(false);
    }
  }

  function download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = `veriga-backup-${shop.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "shop"}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
    done("Downloaded. Now move a copy off this device, for example to your email.");
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="font-semibold">Your shop&apos;s key</h2>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${last ? "bg-mint-50 text-mint-600" : "bg-amber-50 text-amber-900"}`}>
          {last ? `Backed up ${last.toLocaleDateString()}` : "Not backed up yet"}
        </span>
      </div>
      <p className="mt-1 text-sm text-ink-500">
        The key on this device is what makes the shop yours. Lock a copy of it with a passcode, and you can open your shop on any phone or computer, today or after this one is
        lost. Veriga never sees your passcode and can&apos;t reset it.
      </p>
      {!blob ? (
        <div className="mt-4 grid gap-3 sm:max-w-md">
          <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Choose a passcode, letters and numbers" aria-label="Choose a passcode" className="input" autoComplete="new-password" />
          <input type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} placeholder="Type it again" aria-label="Type the passcode again" className="input" autoComplete="new-password" />
          {problem && <p className="text-sm text-amber-700">{problem}</p>}
          {pass2 && pass !== pass2 && <p className="text-sm text-amber-700">The two passcodes don&apos;t match.</p>}
          <Button loading={busy} disabled={!pass || Boolean(problem) || pass !== pass2} onClick={make}>
            {last ? "Make a new backup" : "Make my backup"}
          </Button>
          <p className="text-xs text-ink-400">Write the passcode down somewhere that is not this phone.</p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="rounded-2xl bg-violet-50 p-4">
            <div className="font-semibold text-violet-900">Now save it. Two places are safer than one</div>
            <p className="mt-1 text-sm text-violet-900/80">Easiest: save it with Veriga. Then a new phone only needs your shop&apos;s name and your passcode. We keep it locked and can&apos;t open it.</p>
            <Button className="mt-3 w-full sm:w-auto" loading={sending} onClick={() => void keep()}>
              Save it with Veriga
            </Button>
            <p className="mt-4 text-sm text-violet-900/80">Then keep your own copy too, away from this phone.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {canShare && (
                <Button variant="secondary" onClick={() => void share()}>
                  Send it to myself
                </Button>
              )}
              <Button variant="secondary" onClick={download}>
                Download backup file
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  printSheet(shop, code.current?.innerHTML ?? "", restoreLink(blob));
                  done("Keep the paper somewhere safe, away from your passcode.");
                }}
              >
                Print it
              </Button>
              <Button variant="secondary" onClick={() => void navigator.clipboard?.writeText(restoreLink(blob)).then(() => done("Link copied. Paste it into an email to yourself."), () => undefined)}>
                Copy link
              </Button>
            </div>
            {saved && (
              <p role="status" className="mt-3 text-sm font-medium text-mint-600">
                ✓ {saved}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-4 rounded-2xl p-4 ring-1 ring-ink-200 sm:flex-row sm:items-center">
            <div ref={code} className="mx-auto shrink-0 rounded-2xl bg-white p-2 sm:mx-0">
              <QRCodeSVG value={restoreLink(blob)} size={180} />
            </div>
            <div className="text-sm text-ink-600">
              <b className="text-ink-900">Open it on a second phone now</b>
              <p className="mt-1">Scan this with the other phone&apos;s camera, then type your passcode there. Both phones keep working.</p>
              <p className="mt-2 text-xs text-ink-400">Anyone with this and your passcode controls your shop. For your sales people, use &quot;People who sell for you&quot; instead.</p>
            </div>
          </div>
          <Button variant="ghost" onClick={() => setBlob(null)}>
            {saved ? "Done" : "Close without saving"}
          </Button>
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-ink-500">
        <a href="/restore" className="underline">
          Check that my backup works
        </a>
        {withVeriga && (
          <button className="underline" onClick={() => void forget()}>
            Remove Veriga&apos;s copy
          </button>
        )}
        <button className="underline" onClick={() => setShowRaw((v) => !v)}>
          {showRaw ? "Hide raw key" : "Show raw key (for QIE Wallet import)"}
        </button>
      </div>
      {showRaw && (
        <div className="mt-2 rounded-xl bg-amber-50 p-4 ring-1 ring-amber-200">
          <div className="text-xs font-semibold text-amber-900">Anyone with this key controls your shop, with no passcode. Never share it.</div>
          <div className="mt-2 break-all font-mono text-sm text-ink-900">{exportDeviceKey()}</div>
        </div>
      )}
      <ErrorText error={error} />
    </Card>
  );
}
