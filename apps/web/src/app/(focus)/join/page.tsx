"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useIdentity } from "@/lib/identity";
import { useMerchant } from "@/lib/useMerchant";
import { askToJoin, fetchMyState, matchCode, readJoining, setJoining, setMembership, useMembership } from "@/lib/team";
import { useLang } from "@/lib/i18n";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import { Button, Card, ErrorText, Spinner } from "@/components/ui";

const ADDRESS = /0x[0-9a-fA-F]{40}/;

/// A sales person joins the shop they work for, instead of opening another one.
/// Their phone makes its own key, and the owner approves it.
export default function JoinPage() {
  const { t } = useLang();
  const own = useIdentity();
  const client = useQueryClient();
  const member = useMembership();
  const [shop, setShop] = useState<`0x${string}` | null | undefined>(undefined);
  const [removed, setRemoved] = useState(false);
  const [pasted, setPasted] = useState("");
  const [name, setName] = useState("");
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const fromLink = q.get("shop")?.match(ADDRESS)?.[0] as `0x${string}` | undefined;
    const before = readJoining();
    setRemoved(q.has("removed"));
    if (before && (!fromLink || fromLink.toLowerCase() === before.shop.toLowerCase())) {
      setShop(before.shop);
      setName(before.name);
      setAsked(true);
    } else setShop(fromLink ?? null);
  }, []);

  const m = useMerchant(shop ?? undefined);
  const mine = useMerchant(own.device?.address);
  const shopName = m.qieName ?? m.profile.name;

  const status = useQuery({
    queryKey: ["team-me", own.device?.address, shop],
    queryFn: () => fetchMyState(own.device!, shop!),
    enabled: Boolean(asked && shop && own.device),
    refetchInterval: 6_000,
  });
  const state = status.data?.state;
  useEffect(() => {
    if (!asked || !shop) return;
    if (state === "active") {
      setJoining(null);
      setMembership({ shop, name: status.data?.name ?? name });
    }
    if (state === "removed" || state === "none") {
      setJoining(null);
      setAsked(false);
      if (state === "removed") setError(new Error(t("tm.refused")));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, asked, shop]);

  async function ask() {
    if (!shop) return;
    setError(null);
    setBusy(true);
    try {
      const me = own.device ?? own.createDevice();
      const r = await askToJoin(me, shop, name.trim());
      const v = { shop, name: name.trim() };
      if (r.state === "active") setMembership(v);
      else {
        setJoining(v);
        client.setQueryData(["team-me", me.address, shop], { state: "waiting", name: v.name });
        setAsked(true);
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (shop === undefined) return <Center />;

  if (member && (!shop || member.shop.toLowerCase() === shop.toLowerCase())) return <Joined shop={member.shop} name={member.name} />;

  return (
    <div className="space-y-5">
      <div className="flex justify-end">
        <LanguageSwitch />
      </div>
      {removed && !asked && <div className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">{t("tm.wasRemoved")}</div>}
      {!shop ? (
        <Card>
          <h1 className="text-2xl font-bold">{t("tm.joinTitle")}</h1>
          <p className="mt-2 text-ink-500">{t("tm.joinHow")}</p>
          <input value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder={t("tm.paste")} className="input mt-4" />
          <Button className="mt-3 w-full" disabled={!ADDRESS.test(pasted)} onClick={() => setShop(pasted.match(ADDRESS)![0] as `0x${string}`)}>
            {t("tm.next")}
          </Button>
        </Card>
      ) : m.loading ? (
        <Center />
      ) : !m.registered ? (
        <Card className="text-center">
          <h1 className="text-xl font-bold">{t("tm.noShop")}</h1>
          <p className="mt-2 text-sm text-ink-500">{t("tm.joinHow")}</p>
        </Card>
      ) : asked ? (
        <Card className="text-center">
          <Spinner className="mx-auto h-8 w-8 text-violet-600" />
          <h1 className="mt-4 text-2xl font-bold">{t("tm.waitTitle", { shop: shopName })}</h1>
          <p className="mt-2 text-ink-500">{t("tm.waitBody")}</p>
          {own.device && (
            <div className="mx-auto mt-5 w-fit rounded-2xl bg-canvas px-6 py-3 ring-1 ring-ink-200">
              <div className="text-xs text-ink-500">{t("tm.yourCode")}</div>
              <div className="font-mono text-3xl font-bold tracking-widest">{matchCode(own.device.address)}</div>
            </div>
          )}
        </Card>
      ) : (
        <Card>
          <h1 className="text-2xl font-bold">{t("tm.sellFor", { shop: shopName })}</h1>
          <p className="mt-2 text-ink-500">{t("tm.sellForBody")}</p>
          {mine.registered && <p className="mt-3 rounded-xl bg-violet-50 p-3 text-sm text-violet-900">{t("tm.ownShop", { own: mine.profile.name, shop: shopName })}</p>}
          <label className="mt-5 block text-sm text-ink-600">
            {t("tm.yourName")}
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="given-name" className="input mt-1" />
          </label>
          <Button className="mt-4 w-full py-4 text-base" loading={busy} disabled={name.trim().length < 2} onClick={ask}>
            {t("tm.ask")}
          </Button>
          <ErrorText error={error} />
        </Card>
      )}
    </div>
  );
}

function Center() {
  return (
    <div className="grid place-items-center py-24">
      <Spinner className="h-8 w-8 text-violet-600" />
    </div>
  );
}

function Joined({ shop, name }: { shop: `0x${string}`; name: string }) {
  const { t } = useLang();
  const m = useMerchant(shop);
  return (
    <Card className="text-center">
      <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-mint-50 text-2xl text-mint-600">✓</div>
      <h1 className="mt-4 text-2xl font-bold">{t("tm.inTitle", { shop: m.qieName ?? m.profile.name })}</h1>
      <p className="mt-2 text-ink-500">{t("tm.inBody", { name })}</p>
      <Link href="/sell" className="mt-6 block rounded-full bg-brand py-3.5 font-semibold text-white shadow-glow">
        {t("nav.record")}
      </Link>
    </Card>
  );
}
