"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { decodeOffer, confirmSale, offerSignedByMerchant, needsShopApproval, type SaleOffer } from "@/lib/relay";
import { getOrCreateDeviceAccount, getDeviceAccount, getOrCreateTestCustomerAccount } from "@/lib/deviceKey";
import { fetchMerchant, decodeProfile, fetchVisits, fetchReward, fetchFriendOffer } from "@/lib/api";
import { claimFriends, friendLink, rememberFriendSale } from "@/lib/friends";
import { joinLink, ordinal, rememberReferrer, shareText, siteOrigin } from "@/lib/share";
import { formatUSD, formatLocal } from "@/lib/money";
import { Button, Card, ErrorText, TxLink, Badge, Spinner } from "@/components/ui";
import { useLang } from "@/lib/i18n";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import { WhatsAppIcon } from "@/components/WhatsAppIcon";

/// The customer's side of a cash sale. The offer arrives in the URL fragment,
/// which is never sent to a server. The phone key co-signs and the relayer
/// records the sale on QIE. No app, no wallet, no fee.
/// QIE's contract takes a cash sale up to $5,000. A bigger one is confirmed the
/// same way and kept in the shop's own record.
const ON_QIE_UNITS = 5_000_000_000n;

export default function ConfirmSalePage() {
  const { t, lang } = useLang();
  const [offer, setOffer] = useState<SaleOffer | null | undefined>(undefined);
  const [state, setState] = useState<"idle" | "sending" | "done" | "declined">("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [pendingShop, setPendingShop] = useState(false);
  const [customer, setCustomer] = useState<`0x${string}` | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const o = decodeOffer(window.location.hash.slice(1));
    setOffer(o);
    // If this customer later opens their own shop, the credit goes to this one.
    rememberReferrer(o?.merchant);
    // A second link opened in the same tab only changes the part after "#",
    // so start fresh instead of showing the first one.
    const another = () => window.location.reload();
    window.addEventListener("hashchange", another);
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => {
      clearInterval(t);
      window.removeEventListener("hashchange", another);
    };
  }, []);

  // Check the QR the moment it opens, so a bad one is explained up front
  // instead of after the customer taps "Yes, I paid".
  const signedOk = useQuery({ queryKey: ["offer-sig", offer?.saleRef], queryFn: () => offerSignedByMerchant(offer!), enabled: Boolean(offer && !needsShopApproval(offer)), staleTime: Infinity });
  const merchant = useQuery({ queryKey: ["merchant", offer?.merchant], queryFn: () => fetchMerchant(offer!.merchant), enabled: Boolean(offer) });
  const reward = useQuery({ queryKey: ["reward", offer?.merchant], queryFn: () => fetchReward(offer!.merchant).catch(() => null), enabled: Boolean(offer) });
  const friend = useQuery({ queryKey: ["friend-offer", offer?.merchant], queryFn: () => fetchFriendOffer(offer!.merchant).catch(() => null), enabled: Boolean(offer) });
  // The new receipt takes a moment to be indexed, so retry until it shows up.
  const visits = useQuery({
    queryKey: ["visits", offer?.merchant, customer, txHash],
    queryFn: () => fetchVisits(offer!.merchant, customer!),
    enabled: Boolean(offer && customer && state === "done" && offer.amount <= ON_QIE_UNITS),
    refetchInterval: (q) => ((q.state.data?.visits ?? 0) > 0 || q.state.dataUpdateCount > 40 ? false : 3000),
  });

  // Once the purchase is on record, tell the shop who sent this person.
  const onRecord = (visits.data?.visits ?? 0) > 0;
  useEffect(() => {
    if (onRecord) claimFriends(getDeviceAccount());
  }, [onRecord]);

  if (offer === undefined) {
    return (
      <div className="grid place-items-center py-24">
        <Spinner className="h-8 w-8 text-violet-600" />
      </div>
    );
  }
  if (offer === null) {
    return (
      <Card className="text-center">
        <h1 className="text-xl font-bold">{t("c.badLink")}</h1>
        <p className="mt-2 text-sm text-ink-500">{t("c.askAgain")}</p>
      </Card>
    );
  }

  const usd = Number(offer.amount) / 1e6;
  const big = offer.amount > ON_QIE_UNITS;
  const secondsLeft = Number(offer.deadline) - now;
  const expired = secondsLeft <= 0;
  const profile = decodeProfile(merchant.data?.profileURI);
  const shop = merchant.data?.qieName ?? profile.name;

  const existing = typeof window !== "undefined" ? getDeviceAccount() : null;
  const samePhone = Boolean(existing && existing.address.toLowerCase() === offer.merchant.toLowerCase());

  async function confirm(asTestCustomer = false) {
    setError(null);
    if (samePhone && !asTestCustomer) {
      setError(new Error("SelfSale"));
      return;
    }
    if (signedOk.data === false) {
      setError(new Error("InvalidMerchantSignature"));
      return;
    }
    const sentKey = `veriga.sent.${offer!.saleRef}`;
    // On the seller's own phone, a throwaway key stands in for the customer,
    // so a judge or a new seller can try the whole flow on one device.
    const customerAcct = asTestCustomer ? getOrCreateTestCustomerAccount() : getOrCreateDeviceAccount();
    let sentBefore = false;
    try {
      sentBefore = sessionStorage.getItem(sentKey) === "1";
      sessionStorage.setItem(sentKey, "1");
    } catch {}
    setState("sending");
    if (!asTestCustomer) rememberFriendSale(offer!.merchant, offer!.saleRef);
    try {
      const sent = await confirmSale(customerAcct, offer!);
      setTxHash(sent.txHash);
      setPendingShop(sent.pendingShop);
      setCustomer(customerAcct.address);
      setState("done");
    } catch (e) {
      // A retry after a slow network: this phone's first try already went through.
      if (sentBefore && String((e as Error)?.message ?? e).includes("SaleRefUsed")) {
        setCustomer(customerAcct.address);
        setState("done");
        return;
      }
      setError(e);
      setState("idle");
    }
  }

  if (state === "done") {
    const v = visits.data;
    const r = v?.reward ?? reward.data ?? null;
    const nth = v && v.visits > 0 ? (lang === "en" || lang === "pcm" ? ordinal(v.visits) : String(v.visits)) : null;
    const shopLink = `${siteOrigin()}/m/${merchant.data?.qieName ?? offer.merchant}`;
    return (
      <div className="space-y-4">
        <Card className="text-center">
          <div className="pop mx-auto grid h-16 w-16 place-items-center rounded-full bg-mint-50 text-3xl text-mint-600 ring-8 ring-mint-50/60">
            ✓
          </div>
          <h1 className="mt-4 text-2xl font-bold">{t("c.thanks")}</h1>
          <p className="mt-2 text-ink-500">{big ? t("c.bigDone", { shop }) : t("c.helped")}</p>
          {nth && <div className="mt-3 text-sm font-semibold text-violet-700">{t("c.visit").replace("{n}", nth).replace("{shop}", shop)}</div>}
          {pendingShop && !big && <div className="mt-3 rounded-xl bg-violet-50 p-3 text-sm text-violet-900">{t("c.shopSaves")}</div>}
          {txHash && (
            <div className="mt-3 text-sm">
              <TxLink hash={txHash} label={t("sell.recorded")} />
            </div>
          )}
        </Card>

        {v?.unlocked && v.reward ? (
          <div className="pop rounded-3xl bg-gradient-to-br from-amber-300 to-orange-400 p-5 text-center text-lg font-bold text-ink-900 shadow-lg">
            {t("c.rewardUnlocked").replace("{reward}", v.reward.text)}
          </div>
        ) : (
          r &&
          v?.toNext && (
            <div className="rounded-2xl bg-amber-50 p-4 text-center text-sm font-medium text-amber-900 ring-1 ring-amber-200">
              🎁 {t("c.rewardNext").replace("{left}", String(v.toNext)).replace("{reward}", r.text)}
            </div>
          )
        )}

        {!big && (
          <Link href="/me/receipts" className="block rounded-full bg-ink-900 py-3.5 text-center font-semibold text-white">
            {t("c.seeReceipts")}
          </Link>
        )}
        {friend.data?.text && customer && !samePhone ? (
          <Card className="text-center">
            <div className="font-bold">🎁 {t("f.invite").replace("{reward}", friend.data.text)}</div>
            <p className="mt-1 text-sm text-ink-500">{t("f.how")}</p>
            <button
              onClick={() => shareText(t("f.text").replace("{shop}", shop), friendLink(merchant.data?.qieName ?? offer.merchant, customer))}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-[#25D366] py-3.5 font-semibold text-white"
            >
              <WhatsAppIcon /> {t("f.send")}
            </button>
          </Card>
        ) : (
          <button
            onClick={() => shareText(t("c.shareText").replace("{shop}", shop), shopLink)}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-[#25D366] py-3.5 font-semibold text-white"
          >
            <WhatsAppIcon /> {t("c.share")}
          </button>
        )}

        <Card className="bg-gradient-to-br from-violet-50 to-white">
          <div className="text-lg font-bold">{t("c.ownShop")}</div>
          <p className="mt-1 text-sm text-ink-600">{t("c.ownShopBody")}</p>
          <a href={joinLink(offer.merchant)} className="mt-4 block rounded-full bg-brand py-3 text-center font-semibold text-white shadow-glow">
            {t("c.ownShopCta")}
          </a>
        </Card>
      </div>
    );
  }

  if (state === "declined") {
    return (
      <Card className="text-center">
        <h1 className="text-xl font-bold">{t("c.nothing")}</h1>
        <p className="mt-2 text-sm text-ink-500">{t("c.honest")}</p>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <LanguageSwitch />
      </div>
      <Card className="text-center">
        <div className="text-sm text-ink-500">{t("c.didYouPay")}</div>
        <div className="mt-1 text-xl font-semibold">{merchant.isLoading ? <span className="skeleton inline-block h-6 w-40" /> : shop}</div>
        <div className="mt-2 flex flex-wrap justify-center gap-1.5">
          {merchant.data?.passVerified && <Badge tone="mint">QIE Pass verified</Badge>}
          {merchant.data && <Badge tone="violet">{t("poster.score")} {merchant.data.trustScore}</Badge>}
        </div>
        <div className={`mt-6 break-words font-display font-extrabold tabular-nums tracking-tight ${big ? "text-4xl" : "text-6xl"}`}>{offer.local ? formatLocal(offer.local.amount, offer.local.currency) : formatUSD(usd)}</div>
        {offer.local && <div className="mt-1 text-sm text-ink-400">{t("sell.about", { usd: formatUSD(usd) })}</div>}
        <div className="mt-7 grid gap-2">
          {samePhone ? (
            <>
              <div className="rounded-2xl bg-amber-50 p-4 text-left text-sm text-amber-900 ring-1 ring-amber-200">
                <div className="font-semibold">Confirming without a second phone</div>
                <p className="mt-1">
                  Your customer normally scans this on their own phone. If they don&apos;t have one on them, you can confirm here instead. It is saved
                  as a real, on-chain receipt, just like every cash sale, though it never raises how much the shop can borrow.
                </p>
              </div>
              <Button className="w-full py-4 text-lg" onClick={() => confirm(true)} loading={state === "sending"} disabled={expired}>
                {state === "sending" ? t("c.recording") : "Confirm this sale"}
              </Button>
            </>
          ) : (
            <Button className="w-full py-4 text-lg" onClick={() => confirm()} loading={state === "sending"} disabled={expired}>
              {state === "sending" ? t("c.recording") : t("c.yes")}
            </Button>
          )}
          <Button variant="ghost" onClick={() => setState("declined")} disabled={state === "sending"}>
            {t("c.no")}
          </Button>
        </div>
        <div className="mt-3 text-xs text-ink-400">
          {secondsLeft > 3600 ? null : expired ? <span className="text-amber-600">{t("c.expired")}</span> : `${t("c.expiresIn")} ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`}
        </div>
        {signedOk.data === false && !error && (
          <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
            {t("c.unsigned")}
          </p>
        )}
        <ErrorText error={error} />
      </Card>
      <p className="px-4 text-center text-xs leading-5 text-ink-400">
        {big ? t("c.bigNote") : t("c.privacy")}
      </p>
    </div>
  );
}
