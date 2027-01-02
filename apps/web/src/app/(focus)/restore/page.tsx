"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useDisconnect } from "wagmi";
import { privateKeyToAccount } from "viem/accounts";
import { findBackup, findRawKey, lockFor, markBackupSaved, openBackup } from "@/lib/backup";
import { openFromVeriga } from "@/lib/safe";
import { getDeviceAccount, importDeviceKey, isStaffDevice, setStaffDevice } from "@/lib/deviceKey";
import { decodeProfile, fetchMerchants, findMerchant } from "@/lib/api";
import { setJoining, setMembership, useMembership } from "@/lib/team";
import { waitingFor } from "@/lib/quickSales";
import { useLang } from "@/lib/i18n";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { Button, Card, ErrorText } from "@/components/ui";

const MAX_FILE = 100_000;

interface Opened {
  key: `0x${string}`;
  address: string;
  shop: string | null;
  place: string;
}

/// Brings a shop to this phone or computer from its backup. The backup comes
/// from Veriga (shop name and passcode), the saved file, a pasted message, or the link itself, where it sits in
/// the URL fragment and never reaches a server.
export default function RestorePage() {
  const { t } = useLang();
  const { disconnect } = useDisconnect();
  const member = useMembership();
  const file = useRef<HTMLInputElement>(null);
  const [blob, setBlob] = useState<string | null>(null);
  const [chosen, setChosen] = useState<{ wallet: string; name: string } | null>(null);
  const [pasted, setPasted] = useState("");
  const pasteBox = useTypedEarly<HTMLTextAreaElement>(setPasted);
  const [pass, setPass] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [staffName, setStaffName] = useState<string | null>(null);

  useEffect(() => {
    function readLink() {
      const h = window.location.hash.slice(1);
      if (!h) return;
      const [code, ...rest] = h.split("&");
      const found = findBackup(code);
      if (found) {
        setBlob(found);
        setChosen(null);
        setOpened(null);
        setError(null);
      } else setError(new Error("rs.notBackup"));
      const staffParam = rest.find((p) => p.startsWith("staff="));
      if (staffParam) setStaffName(decodeURIComponent(staffParam.slice("staff=".length)));
      // Clear the backup from the address bar and history once it is read.
      history.replaceState(null, "", window.location.pathname);
    }
    readLink();
    setExisting(getDeviceAccount()?.address ?? null);
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, []);

  async function show(key: `0x${string}`) {
    const address = privateKeyToAccount(key).address;
    const m = await findMerchant(address);
    const p = m && decodeProfile(m.profileURI);
    setOpened({ key, address, shop: m && p ? m.qieName ?? p.name : null, place: [p?.category, p?.city].filter(Boolean).join(", ") });
    setPass("");
    setPasted("");
  }

  async function attempt(work: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const take = (text: string) =>
    attempt(async () => {
      const found = findBackup(text);
      const raw = found ? null : findRawKey(text);
      if (raw) return show(raw);
      if (!found) throw new Error("rs.notBackup");
      setBlob(found);
      setPasted("");
    });

  const unlock = () =>
    attempt(async () => {
      if (blob) return show(await openBackup(blob, pass));
      const kept = await openFromVeriga(chosen!.wallet, await lockFor(pass, chosen!.wallet));
      return show(await openBackup(kept, pass));
    });

  function startAgain() {
    setBlob(null);
    setChosen(null);
    setOpened(null);
    setPass("");
    setAgreed(false);
    setError(null);
  }

  function finish() {
    if (!opened) return;
    void attempt(async () => {
      importDeviceKey(opened.key);
      // This is the owner's phone now, whatever it was before.
      setMembership(null);
      setJoining(null);
      if (staffName) setStaffDevice(staffName);
      else markBackupSaved(opened.address);
      // A connected wallet would be used instead of the shop just restored.
      disconnect();
      setDone(opened.shop ?? "Veriga");
    });
  }

  const message = error instanceof Error && error.message.startsWith("rs.") ? new Error(t(error.message)) : error;

  if (done) {
    return (
      <div className="space-y-5">
        <Card className="text-center">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-mint-50 text-2xl text-mint-600">✓</div>
          {staffName ? (
            <>
              <h1 className="mt-4 text-2xl font-bold">You&apos;re set up to sell for {done}</h1>
              <p className="mt-2 text-ink-500">Signed in as {staffName}. This phone can ring up sales, nothing else.</p>
              <Link href="/sell" className="mt-6 block rounded-full bg-brand py-3 font-semibold text-white shadow-glow">
                {t("nav.record")}
              </Link>
            </>
          ) : (
            <>
              <h1 className="mt-4 text-2xl font-bold">{t("rs.done", { shop: done })}</h1>
              <p className="mt-2 text-ink-500">{t("rs.doneBody")}</p>
              <div className="mt-6 grid gap-2 sm:grid-cols-2">
                <Link href="/dashboard/today" className="rounded-full bg-brand py-3 font-semibold text-white shadow-glow">
                  {t("rs.today")}
                </Link>
                <Link href="/sell" className="rounded-full bg-white py-3 font-semibold ring-1 ring-ink-200">
                  {t("nav.record")}
                </Link>
              </div>
              <p className="mt-5 text-sm text-ink-500">{t("rs.doneNames")}</p>
            </>
          )}
        </Card>
        {!staffName && (
          <details className="text-center text-sm text-ink-600">
            <summary className="inline-block cursor-pointer list-none py-2 underline [&::-webkit-details-marker]:hidden">{t("rs.stolen")}</summary>
            <p className="mt-1">{t("rs.stolenBody")}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <a href="https://www.google.com/android/find" target="_blank" rel="noreferrer" className="rounded-full bg-white px-4 py-2 font-semibold ring-1 ring-ink-200">
                {t("rs.android")}
              </a>
              <a href="https://www.icloud.com/find" target="_blank" rel="noreferrer" className="rounded-full bg-white px-4 py-2 font-semibold ring-1 ring-ink-200">
                {t("rs.iphone")}
              </a>
            </div>
          </details>
        )}
      </div>
    );
  }

  const same = Boolean(opened && existing && existing.toLowerCase() === opened.address.toLowerCase());
  const replacing = Boolean(opened && existing && !same);
  const waiting = replacing ? waitingFor(existing!) : 0;
  const nothingToDo = same && !member && !staffName && !isStaffDevice();

  return (
    <div className="space-y-5">
      <div>
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-3xl font-bold">{staffName ? `Set up this phone for ${staffName}` : t("rs.title")}</h1>
          <LanguageSwitch />
        </div>
        <p className="mt-2 text-ink-500">{staffName ? "The shop owner shared a cashier sign-in. Type the passcode they gave you." : t("rs.sub")}</p>
      </div>

      <Card>
        {opened ? (
          <div className="grid gap-4">
            {opened.shop ? (
              <div className="rounded-2xl bg-violet-50 p-4">
                <div className="text-sm text-violet-800">{t("rs.yours")}</div>
                <div className="mt-0.5 text-2xl font-bold text-ink-900">{opened.shop}</div>
                {opened.place && <div className="text-sm text-ink-500">{opened.place}</div>}
              </div>
            ) : (
              <p className="text-ink-600">{t("rs.noShop")}</p>
            )}
            {nothingToDo ? (
              <>
                <p className="text-sm font-medium text-mint-600">✓ {t("rs.already")}</p>
                <Link href="/dashboard" className="rounded-full bg-brand py-3 text-center font-semibold text-white shadow-glow">
                  {t("rs.goShop")}
                </Link>
              </>
            ) : waiting > 0 ? (
              <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">{t("rs.waiting", { n: waiting })}</p>
            ) : (
              <>
                {(replacing || member) && (
                  <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
                    <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1" />
                    <span>{t(member ? "rs.replaceTeam" : "rs.replace")}</span>
                  </label>
                )}
                <Button className="py-3.5" disabled={(replacing || Boolean(member)) && !agreed} onClick={finish}>
                  {staffName ? `Set up this phone for ${staffName}` : t(opened.shop ? "rs.put" : "rs.putKey")}
                </Button>
              </>
            )}
            <button onClick={startAgain} className="text-sm text-ink-500 underline">
              {t("rs.other")}
            </button>
          </div>
        ) : blob || chosen ? (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (pass) void unlock();
            }}
          >
            {chosen ? <div className="text-xl font-bold">{chosen.name}</div> : <div className="font-semibold text-mint-600">✓ {t("rs.found")}</div>}
            <label className="text-sm text-ink-600">
              {t(chosen ? "rs.cloudPass" : "rs.foundBody")}
              <span className="relative mt-2 block">
                <input type={visible ? "text" : "password"} value={pass} onChange={(e) => setPass(e.target.value)} placeholder={t("rs.pass")} className="input w-full pr-20" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus />
                <button type="button" onClick={() => setVisible((v) => !v)} className="absolute inset-y-0 right-0 px-4 text-sm font-semibold text-violet-700">
                  {t(visible ? "rs.hide" : "rs.show")}
                </button>
              </span>
            </label>
            <Button type="submit" className="py-3.5" loading={busy} disabled={pass.length < 6}>
              {t(busy ? "rs.opening" : "rs.open")}
            </Button>
            <button type="button" onClick={startAgain} className="text-sm text-ink-500 underline">
              {t("rs.other")}
            </button>
          </form>
        ) : (
          <div className="grid gap-3">
            <FindShop pick={(s) => (setError(null), setChosen(s))} />
            <div className="mt-3 border-t border-ink-100 pt-5">
              <div className="font-semibold">{t("rs.step1")}</div>
              <p className="mt-1 text-sm text-ink-500">{t("rs.step1Body")}</p>
            </div>
            <input
              ref={file}
              type="file"
              accept=".txt,text/plain"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void (f.size > MAX_FILE ? take("") : f.text().then(take, () => take("")));
              }}
            />
            <Button variant="secondary" className="py-3.5" onClick={() => file.current?.click()}>
              {t("rs.file")}
            </Button>
            <p className="text-sm text-ink-500">{t("rs.tap")}</p>
            <label className="mt-2 text-sm font-medium text-ink-700">
              {t("rs.paste")}
              <textarea ref={pasteBox} value={pasted} onChange={(e) => setPasted(e.target.value)} rows={3} placeholder={t("rs.pastePh")} className="input mt-1 w-full text-sm" autoComplete="off" autoCapitalize="none" spellCheck={false} />
            </label>
            {pasted.trim() && (
              <Button variant="secondary" loading={busy} onClick={() => void take(pasted)}>
                {t("rs.next")}
              </Button>
            )}
          </div>
        )}
        <ErrorText error={message} />
      </Card>

      {!staffName && !opened && !blob && !chosen && (
        <div className="divide-y divide-ink-100 rounded-2xl bg-white ring-1 ring-ink-200">
          <Help title={t("rs.haveOld")}>{t("rs.haveOldBody")}</Help>
          <Help title={t("rs.none")}>
            {t("rs.noneBody")}
            <Link href="/onboard" className="link mt-2 block">
              {t("nav.openShop")}
            </Link>
          </Help>
          <Help title={t("rs.wallet")}>
            <span className="mb-3 block">{t("rs.walletBody")}</span>
            <ConnectWalletButton />
          </Help>
        </div>
      )}
    </div>
  );
}

/// On a slow network someone can type before the page is ready to listen.
function useTypedEarly<T extends HTMLInputElement | HTMLTextAreaElement>(take: (text: string) => void) {
  const box = useRef<T>(null);
  useEffect(() => {
    if (box.current?.value) take(box.current.value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return box;
}

const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/// Shop names are public, so a new phone can find its shop without a file.
function FindShop({ pick }: { pick: (s: { wallet: string; name: string }) => void }) {
  const { t, locale } = useLang();
  const [q, setQ] = useState("");
  const box = useTypedEarly<HTMLInputElement>(setQ);
  const want = plain(q.trim());
  const typed = want.length >= 2;
  const shops = useQuery({ queryKey: ["merchants"], queryFn: fetchMerchants, enabled: typed, staleTime: 60_000 });
  const found = typed
    ? (shops.data ?? [])
        .map((s) => ({ ...s, p: decodeProfile(s.profileURI) }))
        .filter((s) => plain(s.p.name).includes(want) || s.qieName?.includes(want) || s.wallet.toLowerCase() === want)
        .sort((a, b) => Number(plain(b.p.name) === want) - Number(plain(a.p.name) === want))
        .slice(0, 6)
    : [];
  return (
    <div className="min-w-0">
      <div className="font-semibold">{t("rs.byName")}</div>
      <p className="mt-1 text-sm text-ink-500">{t("rs.byNameBody")}</p>
      <input ref={box} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("rs.namePh")} aria-label={t("rs.namePh")} className="input mt-3 w-full" autoComplete="organization" />
      {found.length > 0 && (
        <ul className="mt-2 divide-y divide-ink-100 overflow-hidden rounded-2xl ring-1 ring-ink-200">
          {found.map((s) => (
            <li key={s.wallet}>
              <button onClick={() => pick({ wallet: s.wallet, name: s.p.name })} className="flex w-full items-center justify-between gap-3 p-3 text-left hover:bg-canvas">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{s.p.name}</span>
                  <span className="block truncate text-xs text-ink-500">{[s.p.category, s.p.city, t("rs.opensince", { date: new Date(s.createdAt).toLocaleDateString(locale) })].filter(Boolean).join(", ")}</span>
                </span>
                <span className="text-violet-700">›</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {typed && shops.isPending && <p className="mt-2 text-sm text-ink-500">{t("rs.searching")}</p>}
      {typed && shops.isError && <p className="mt-2 text-sm text-rose-600">{t("rs.offline")}</p>}
      {typed && shops.data && !found.length && <p className="mt-2 text-sm text-ink-600">{t("rs.noneFound")}</p>}
    </div>
  );
}

function Help({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group p-4">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-medium text-ink-900">
        {title}
        <span className="text-ink-400 transition group-open:rotate-90" aria-hidden>
          ›
        </span>
      </summary>
      <div className="mt-2 text-sm leading-6 text-ink-600">{children}</div>
    </details>
  );
}
