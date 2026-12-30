"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useShop, ShopGate } from "@/components/app/useShop";
import { BackupCard } from "@/components/app/BackupCard";
import { backupSavedAt } from "@/lib/backup";
import { useCustomerNames } from "@/lib/customerNames";
import { useQuickSales } from "@/lib/quickSales";
import { downloadHistory, useSafe } from "@/lib/safe";
import { Button, Card, ErrorText } from "@/components/ui";

const FILE_AT = "veriga.historyFile.v1:";
const date = (d: Date) => d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export default function BackupPage() {
  return (
    <ShopGate>
      <Backup />
    </ShopGate>
  );
}

/// One place that answers "is my shop safe?" and fixes whatever isn't.
function Backup() {
  const { id, m, sales, salesLoading } = useShop();
  const address = id.address!;
  const phone = id.mode === "device";
  const quick = useQuickSales(id);
  const safe = useSafe(id);
  const { names } = useCustomerNames(address);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [fileAt, setFileAt] = useState<Date | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    setSavedAt(backupSavedAt(address));
    try {
      const t = localStorage.getItem(FILE_AT + address.toLowerCase());
      setFileAt(t ? new Date(t) : null);
    } catch {
      setFileAt(null);
    }
  }, [address]);

  async function download() {
    setError(null);
    setResult(null);
    setCount(0);
    try {
      const n = await downloadHistory(id, names, setCount);
      setResult(n === 1 ? "Your file has 1 sale." : `Your file has all ${n.toLocaleString()} sales.`);
      setFileAt(new Date());
      try {
        localStorage.setItem(FILE_AT + address.toLowerCase(), new Date().toISOString());
      } catch {
        // Private browsing: only the date is forgotten.
      }
    } catch (e) {
      setError(e);
    } finally {
      setCount(null);
    }
  }

  const waiting = quick.all.filter((s) => s.waiting).length;
  const going = quick.all.filter((s) => !s.waiting && !s.txHash && !s.cancelledAt).length;
  const total = sales.length + quick.all.length - waiting;
  const cloud = safe.data?.backupAt ? new Date(safe.data.backupAt) : null;
  const named = Object.keys(names).length;
  const keySafe = !phone || Boolean(cloud || savedAt);
  const checking = phone && safe.isLoading;

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">Backup and safety</h1>
        <p className="mt-1 text-ink-500">Lose your phone, not your shop. This page shows what is safe and what still needs you.</p>
      </div>

      <Card className="!p-0">
        <div className={`flex items-center gap-4 rounded-t-[inherit] p-5 ${checking ? "bg-canvas" : keySafe ? "bg-mint-50" : "bg-amber-50"}`}>
          <Shield ok={keySafe} />
          <div>
            <div className="text-lg font-bold">{checking ? "Checking your shop" : keySafe ? "You can bring this shop back" : "One step left: back up your key"}</div>
            <p className="text-sm text-ink-600">
              {checking ? "A moment." : keySafe ? "If this phone is lost, open veriga.xyz/restore on another one." : "Your sales are safe, but without a backup you can't open this shop on a new phone."}
            </p>
          </div>
        </div>
        <ul className="divide-y divide-ink-100">
          <Row ok={!waiting && !quick.locked} title="Sales history">
            {quick.locked
              ? "Your wallet has to sign before private sales show here. They are saved."
              : waiting
                ? `${waiting} ${waiting === 1 ? "sale is" : "sales are"} still only on this phone. Connect to the internet and ${waiting === 1 ? "it goes" : "they go"} by ${waiting === 1 ? "itself" : "themselves"}.`
                : salesLoading || (quick.loading && !quick.all.length)
                  ? "Counting your sales."
                  : `${total.toLocaleString()} ${total === 1 ? "sale" : "sales"} saved with Veriga${going ? `, ${going} on the way to QIE` : total ? " and recorded on QIE" : ""}.`}
          </Row>
          <Row ok={keySafe} title="Your shop's key">
            {!phone
              ? "QIE Wallet holds it. Its own recovery words bring this shop back, so keep those safe."
              : checking
                ? "Checking."
                : cloud
                  ? `Saved with Veriga on ${date(cloud)}, locked with your passcode.${savedAt ? " You also have your own copy." : " Keep your own copy too."}`
                  : savedAt
                    ? `Your own copy was made on ${date(savedAt)}. Save one with Veriga too, in case it gets lost.`
                    : "Only on this device. If you lose it, you lose the shop."}
          </Row>
          <Row ok={phone ? !named || Boolean(safe.data?.names) : !named} title="Customer names">
            {!named
              ? "No names yet. When you name a customer, it is backed up for you."
              : phone
                ? safe.data?.names
                  ? `${named} ${named === 1 ? "name" : "names"}, copied to Veriga in a form only your shop can read.`
                  : `${named} ${named === 1 ? "name is" : "names are"} waiting to be copied. That happens by itself when you are online.`
                : `${named} ${named === 1 ? "name is" : "names are"} only on this device. A shop opened with a wallet can't copy them yet.`}
          </Row>
          <Row ok title="Debt book, sales people and rewards">
            Saved with Veriga. They come back with your shop.
          </Row>
        </ul>
      </Card>

      {phone && <BackupCard shop={m.qieName ?? m.profile.name} signer={id} savedAt={savedAt} onSaved={() => setSavedAt(new Date())} />}

      <Card>
        <h2 className="font-semibold">Your full sales history, in your hands</h2>
        <p className="mt-1 text-sm text-ink-500">
          Every sale from the first day, scanned or not, in one file for Excel or Google Sheets. It holds the proof for each sale you saved without scanning, so keep it private.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button loading={count !== null} onClick={() => void download()}>
            {count ? `${count.toLocaleString()} sales` : "Download full history"}
          </Button>
          {(result || fileAt) && <span className={`text-sm ${result ? "font-medium text-mint-600" : "text-ink-500"}`}>{result ? `✓ ${result}` : `Last downloaded ${date(fileAt!)}`}</span>}
        </div>
        <p className="mt-3 text-xs text-ink-500">
          A good habit is once a month. Your debt book has its own download in{" "}
          <a href="/dashboard/debts" className="underline">
            Debt book
          </a>
          .
        </p>
        <ErrorText error={error} />
      </Card>
    </div>
  );
}

function Shield({ ok }: { ok: boolean }) {
  return (
    <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-white ${ok ? "text-mint-600" : "text-amber-600"}`}>
      <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12 3l8 3v6c0 4.5-3.2 7.7-8 9-4.8-1.3-8-4.5-8-9V6z" />
        <path d={ok ? "M8.5 12l2.5 2.5 4.5-5" : "M12 8v5M12 16v.01"} />
      </svg>
    </span>
  );
}

function Row({ ok, title, children }: { ok: boolean; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 px-5 py-4">
      <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-xs font-bold text-white ${ok ? "bg-mint-500" : "bg-amber-600"}`} aria-label={ok ? "Safe" : "Needs attention"}>
        {ok ? "✓" : "!"}
      </span>
      <div>
        <div className="font-medium">{title}</div>
        <div className="text-sm text-ink-500">{children}</div>
      </div>
    </li>
  );
}
