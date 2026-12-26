"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { privateKeyToAccount } from "viem/accounts";
import { openBackup, looksLikeBackup } from "@/lib/backup";
import { getDeviceAccount, importDeviceKey, setStaffDevice } from "@/lib/deviceKey";
import { fetchMerchant, decodeProfile } from "@/lib/api";
import { Button, Card, ErrorText } from "@/components/ui";

/// Opens a Veriga shop backup on this phone. The backup arrives in the URL
/// fragment (from scanning the backup QR), which never reaches a server.
export default function RestorePage() {
  const [blob, setBlob] = useState("");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<{ key: `0x${string}`; address: string; shop: string | null } | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [overwriteOk, setOverwriteOk] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [staffName, setStaffName] = useState<string | null>(null);

  useEffect(() => {
    const h = window.location.hash.slice(1);
    const [blobPart, ...rest] = h.split("&");
    if (looksLikeBackup(blobPart)) setBlob(blobPart);
    const staffParam = rest.find((p) => p.startsWith("staff="));
    if (staffParam) setStaffName(decodeURIComponent(staffParam.slice("staff=".length)));
    // Clear the backup from the address bar and history once it is read.
    if (h) history.replaceState(null, "", window.location.pathname);
    setExisting(getDeviceAccount()?.address ?? null);
  }, []);

  async function unlock() {
    setError(null);
    setBusy(true);
    try {
      const key = await openBackup(blob, pass);
      const address = privateKeyToAccount(key).address;
      const m = await fetchMerchant(address);
      setPending({ key, address, shop: m ? m.qieName ?? decodeProfile(m.profileURI).name : null });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function finish() {
    if (!pending) return;
    importDeviceKey(pending.key);
    if (staffName) setStaffDevice(staffName);
    setDone(pending.shop ?? pending.address);
  }

  if (done) {
    return (
      <Card className="text-center">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-mint-50 text-2xl text-mint-600">✓</div>
        {staffName ? (
          <>
            <h1 className="mt-4 text-2xl font-bold">You&apos;re set up to sell for {done}</h1>
            <p className="mt-2 text-ink-500">Signed in as {staffName}. This phone can ring up sales, nothing else.</p>
            <Link href="/sell" className="mt-6 block rounded-full bg-brand py-3 font-semibold text-white shadow-glow">
              Record a sale
            </Link>
          </>
        ) : (
          <>
            <h1 className="mt-4 text-2xl font-bold">Your shop is on this phone</h1>
            <p className="mt-2 text-ink-500">{done} is ready. Your sales history and trust score came with it, because they live on QIE. To hear about each confirmed sale here, turn on sale alerts in Settings.</p>
            <div className="mt-6 grid grid-cols-2 gap-2">
              <Link href="/dashboard/today" className="rounded-full bg-brand py-3 font-semibold text-white shadow-glow">
                See today&apos;s sales
              </Link>
              <Link href="/sell" className="rounded-full bg-white py-3 font-semibold ring-1 ring-ink-200">
                Record a sale
              </Link>
            </div>
          </>
        )}
      </Card>
    );
  }

  const replacing = pending && existing && existing.toLowerCase() !== pending.address.toLowerCase();

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-3xl font-bold">{staffName ? `Set up this phone for ${staffName}` : "Restore your shop"}</h1>
        <p className="mt-1 text-ink-500">
          {staffName ? "The shop owner shared a cashier sign-in. Type the passcode they gave you." : "Bring your Veriga shop to this phone with your backup and passcode."}
        </p>
      </div>
      <Card>
        {!pending ? (
          <div className="grid gap-3">
            {!blob && (
              <label className="text-sm text-ink-600">
                Backup code
                <textarea value={blob} onChange={(e) => setBlob(e.target.value.trim().replace(/^https?:\/\/\S*#/, ""))} rows={3} placeholder="Or paste the link or code from your backup file" className="input mt-1 font-mono text-xs" />
              </label>
            )}
            {!blob && (
              <ol className="list-decimal space-y-1 rounded-xl bg-violet-50 p-3 pl-8 text-sm text-violet-900">
                <li>On the phone that has your shop, open Settings and find &quot;Back up your shop&quot;.</li>
                <li>Choose a passcode, then scan the code it shows with this phone, or open its link here.</li>
                <li>Type the same passcode on this screen.</li>
              </ol>
            )}
            {blob && <div className="rounded-xl bg-violet-50 p-3 text-sm text-violet-900">Backup found. Type your passcode to open it.</div>}
            <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Your passcode" className="input" autoComplete="current-password" />
            <Button loading={busy} disabled={!looksLikeBackup(blob) || pass.length < 6} onClick={unlock}>
              {busy ? "Opening (takes a few seconds)" : "Open backup"}
            </Button>
          </div>
        ) : (
          <div className="grid gap-3">
            <div className="text-lg font-semibold">{pending.shop ? `Found your shop: ${pending.shop}` : "Backup opened"}</div>
            {!pending.shop && <p className="text-sm text-ink-500">This key isn&apos;t a registered shop yet. It may hold customer receipts.</p>}
            {replacing && (
              <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
                <input type="checkbox" checked={overwriteOk} onChange={(e) => setOverwriteOk(e.target.checked)} className="mt-1" />
                <span>
                  This phone already has a different Veriga key. Restoring replaces it here. If that key is a shop or holds receipts you want, back it up first in
                  Settings. I understand.
                </span>
              </label>
            )}
            <Button disabled={Boolean(replacing) && !overwriteOk} onClick={finish}>
              {staffName ? `Set up this phone for ${staffName}` : "Put this shop on this phone"}
            </Button>
          </div>
        )}
        <ErrorText error={error} />
      </Card>
    </div>
  );
}
