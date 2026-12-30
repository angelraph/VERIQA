"use client";

import { useEffect, useMemo, useState } from "react";
import { NameCustomer } from "@/components/app/NameCustomer";
import { QRCodeSVG } from "qrcode.react";
import { parseUnits, encodeFunctionData } from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { paymentReceiptsAbi, salesLedgerAbi } from "@veriga/shared";
import { ADDR } from "@/lib/config";
import { useShop, ShopGate } from "@/components/app/useShop";
import { signSaleOffer, encodeOffer, unsignedOffer, needsShopApproval, fetchPendingConfirmation, OfferSignatureError, type SaleOffer } from "@/lib/relay";
import { fetchMerchantSales } from "@/lib/api";
import { useMoney, formatUSD, formatLocal, groupTyped, symbolFor, CURRENCIES } from "@/lib/money";
import { Button, Card, ErrorText, TxLink, Spinner } from "@/components/ui";
import { useLang } from "@/lib/i18n";
import { postAction, randomId } from "@/lib/appActions";
import { getStaffName, isStaffDevice } from "@/lib/deviceKey";
import { announceOffer } from "@/lib/team";
import { TeamQuestion } from "@/components/app/Team";
import { removeQuickSale, saveQuickSale } from "@/lib/quickSales";

const cashier = () => (isStaffDevice() ? getStaffName() ?? undefined : undefined);

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"];
/// The older receipts contract stops here. Veriga puts a bigger sale, and any sale
/// by a sales person, on QIE by itself through SalesLedger.
const CASH_CAP_UNITS = 5_000_000_000n;
const SAVE_CAP_UNITS = 100_000_000_000_000n;
/// Long enough for a phone that is offline when the customer confirms.
const TEAM_OFFER_SECONDS = 30 * 86_400;
const PAID_BY_KEY = "veriga.paidBy";
const BROKEN_KEY = "veriga.walletTypedSigBroken";

export default function SellPage() {
  return (
    <ShopGate>
      <Sell />
    </ShopGate>
  );
}

function Sell() {
  const { id, m, member, shop } = useShop();
  const money = useMoney();
  const { t } = useLang();
  const [entry, setEntry] = useState("");
  const [mode, setMode] = useState<"cash" | "crypto">("cash");
  const [offer, setOffer] = useState<SaleOffer | null>(null);
  const [showCryptoQr, setShowCryptoQr] = useState(false);
  const [coin, setCoin] = useState<"qusdc" | "qie">("qusdc");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState("");
  const [approving, setApproving] = useState(false);
  const [approvedTx, setApprovedTx] = useState<string | null>(null);
  const [quick, setQuick] = useState<{ id: string; label: string; state: "sent" | "waiting" | "removed" } | null>(null);
  const [saving, setSaving] = useState(false);
  // For a bank transfer the seller first checks their own bank app, because
  // fake alerts and screenshots look real. Holds what they were about to do.
  const [paidBy, setPaidBy] = useState<"cash" | "transfer">("cash");
  const [checking, setChecking] = useState<(() => Promise<void>) | null>(null);
  useEffect(() => {
    setOrigin(window.location.origin);
    // The Capital page links here with ?mode=crypto when a shop is collecting
    // crypto-paid sales toward its first advance.
    if (new URLSearchParams(window.location.search).get("mode") === "crypto") setMode("crypto");
    try {
      if (localStorage.getItem(PAID_BY_KEY) === "transfer") setPaidBy("transfer");
    } catch {
      // Private browsing: start with cash.
    }
  }, []);

  const localAmount = Number(entry || "0");
  const usd = money.currency === "USD" ? localAmount : money.toUSD(localAmount);
  const units = useMemo(() => {
    if (!usd || usd <= 0) return 0n;
    try {
      return parseUnits(usd.toFixed(6), 6);
    } catch {
      return 0n;
    }
  }, [usd]);

  const watch = useQuery({
    queryKey: ["sales-watch", shop, offer?.saleRef],
    queryFn: () => fetchMerchantSales(shop!, 20),
    enabled: Boolean(offer && shop && !member),
    refetchInterval: 3_000,
  });
  const indexed = offer ? watch.data?.find((s) => s.invoiceRef.toLowerCase() === offer.saleRef.toLowerCase()) : undefined;
  const onChain = useReadContract({
    address: ADDR.receipts,
    abi: paymentReceiptsAbi,
    functionName: "saleRefUsed",
    args: offer && shop ? [shop, offer.saleRef] : undefined,
    query: { enabled: Boolean(offer && shop && !indexed), refetchInterval: 2_000 },
  });

  const onLedger = useReadContract({
    address: ADDR.ledger,
    abi: salesLedgerAbi,
    functionName: "confirmed",
    args: offer && shop ? [shop, offer.saleRef] : undefined,
    query: { enabled: Boolean(ADDR.ledger && offer && shop && !indexed && (member || offer.amount > CASH_CAP_UNITS)), refetchInterval: (q) => (q.state.data ? false : 2_000) },
  });
  const onQie = onChain.data === true || onLedger.data === true;

  function choosePaidBy(x: "cash" | "transfer") {
    setPaidBy(x);
    try {
      localStorage.setItem(PAID_BY_KEY, x);
    } catch {
      // It still works for this sale.
    }
  }
  const afterCheck = (go: () => Promise<void>) => (paidBy === "transfer" ? setChecking(() => go) : void go());

  function reset() {
    setChecking(null);
    setQuick(null);
    setOffer(null);
    setApprovedTx(null);
    setShowCryptoQr(false);
    setCopied(false);
  }

  function press(k: string) {
    reset();
    if (k === "⌫") return setEntry((e) => e.slice(0, -1));
    if (k === "." && entry.includes(".")) return;
    if (entry.replace(".", "").length >= 12) return;
    setEntry((e) => (e === "0" && k !== "." ? k : e + k));
  }

  async function createCashQr() {
    setError(null);
    setBusy(true);
    try {
      let o: SaleOffer;
      // Some wallet apps sign in a way QIE rejects. Once we know, skip straight
      // to a QR the shop approves after the customer confirms.
      const walletSigBroken = id.mode === "wallet" && localStorage.getItem(BROKEN_KEY) === id.address;
      if (member || units > CASH_CAP_UNITS) {
        // Written down first, so the owner's phone accepts it once the customer confirms.
        const local = money.currency !== "USD" ? { currency: money.currency, amount: localAmount } : undefined;
        o = unsignedOffer(shop!, units, TEAM_OFFER_SECONDS);
        await announceOffer(id, shop!, { saleRef: o.saleRef, amount: units.toString(), local });
      } else if (walletSigBroken) {
        o = unsignedOffer(id.address!, units);
      } else {
        try {
          o = await signSaleOffer({ address: id.address!, signTypedData: id.signTypedData as never }, units);
        } catch (e) {
          if (!(e instanceof OfferSignatureError) || id.mode !== "wallet") throw e;
          localStorage.setItem(BROKEN_KEY, id.address!);
          o = unsignedOffer(id.address!, units);
        }
      }
      o.local = money.currency !== "USD" ? { currency: money.currency, amount: localAmount } : undefined;
      setOffer(o);
      // Lets the owner see who sold it. The sale goes on even if this fails.
      const seller = member ? undefined : cashier();
      if (seller) void postAction("/growth/quick/seller", id, "seller.set", { saleRef: o.saleRef, seller }).catch(() => undefined);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  /// For a customer with no smartphone, or no time to scan: the shop saves the
  /// sale by itself, and Veriga says so. From the QR screen it keeps that QR's
  /// reference, so a customer who scans after all is not counted twice.
  async function saveWithoutScan() {
    if (saving) return;
    setError(null);
    setSaving(true);
    const sale = { id: offer ? offer.saleRef.slice(2).toLowerCase() : randomId(), amount: units.toString(), local: { currency: money.currency, amount: localAmount }, seller: member?.name ?? cashier(), forShop: member?.shop };
    let shown = false;
    try {
      // The sale is safe on this phone at once, so the seller moves on while it is sent.
      const state = await saveQuickSale(id, sale, () => {
        shown = true;
        setQuick({ id: sale.id, label: amountLabel, state: "sent" });
        setSaving(false);
      });
      if (!shown) setQuick({ id: sale.id, label: amountLabel, state });
      else setQuick((q) => (q?.id === sale.id && q.state !== "removed" ? { ...q, state } : q));
    } catch (e) {
      setQuick((q) => (q?.id === sale.id ? null : q));
      setError(e);
    } finally {
      setSaving(false);
    }
  }
  async function undoQuick() {
    if (!quick) return;
    setError(null);
    setSaving(true);
    try {
      await removeQuickSale(id, quick.id, member?.shop);
      setQuick({ ...quick, state: "removed" });
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }

  // Approval QR: when the customer confirms, the shop's wallet saves the sale.
  const pending = useQuery({
    queryKey: ["pending-confirmation", offer?.saleRef],
    queryFn: () => fetchPendingConfirmation(offer!.saleRef),
    enabled: Boolean(offer && needsShopApproval(offer) && !onQie && !indexed),
    refetchInterval: (q) => (q.state.data ? false : 2_000),
  });
  /// These are saved in the shop's record the moment the customer confirms.
  const big = Boolean(offer && offer.amount > CASH_CAP_UNITS);
  const inRecord = Boolean(member) || big;
  const confirmed =
    indexed ??
    (offer && (onQie || approvedTx || (inRecord && pending.data))
      ? { amountUSD: Number(offer.amount) / 1e6, txHash: approvedTx ?? ("" as string) }
      : undefined);
  async function approveSale() {
    if (!offer || !pending.data) return;
    setError(null);
    setApproving(true);
    try {
      const p = pending.data;
      const data = encodeFunctionData({
        abi: paymentReceiptsAbi,
        functionName: "recordAttestedSale",
        args: [p.customer, BigInt(p.amount), offer.saleRef, BigInt(p.deadline), p.customerSignature],
      });
      setApprovedTx(await id.send(ADDR.receipts, data));
    } catch (e) {
      setError(e);
    } finally {
      setApproving(false);
    }
  }
  // Open the wallet as soon as the customer confirms, so the seller only taps once.
  useEffect(() => {
    if (!inRecord && pending.data && !approving && !approvedTx && !error) void approveSale();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending.data]);

  const payTarget = m.qieName ?? shop;
  const cryptoQuery = new URLSearchParams();
  if (usd) cryptoQuery.set("amount", usd.toFixed(2));
  if (coin === "qie") cryptoQuery.set("pay", "qie");
  const cryptoQs = cryptoQuery.toString();
  const cryptoUrl = `${origin}/pay/${payTarget}${cryptoQs ? `?${cryptoQs}` : ""}`;
  const cashUrl = offer ? `${origin}/c#${encodeOffer(offer)}` : "";
  const shareUrl = mode === "cash" ? cashUrl : cryptoUrl;

  async function share() {
    if (navigator.share) {
      navigator.share({ title: `Pay ${m.profile.name}`, url: shareUrl }).catch(() => undefined);
      return;
    }
    await navigator.clipboard?.writeText(shareUrl).catch(() => undefined);
    setCopied(true);
  }

  const amountLabel = money.currency === "USD" ? formatUSD(localAmount) : formatLocal(localAmount, money.currency);

  return (
    <div className="mx-auto max-w-md space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-medium uppercase tracking-wide text-ink-400">{t("sell.sellingAs")}</div>
          <div className="truncate font-semibold">{m.qieName ?? m.profile.name}</div>
        </div>
        <div className="flex rounded-full bg-white p-1 text-sm ring-1 ring-ink-200">
          {(["cash", "crypto"] as const).map((x) => (
            <button
              key={x}
              onClick={() => {
                setMode(x);
                reset();
              }}
              className={`rounded-full px-3.5 py-1.5 font-medium transition ${mode === x ? "bg-ink-900 text-white" : "text-ink-500"}`}
            >
              {x === "cash" ? t("sell.cashTab") : t("sell.crypto")}
            </button>
          ))}
        </div>
      </div>

      <>
        {confirmed ? (
          <div key="done" className="rise">
            <Card className="text-center">
              <div className="pop mx-auto grid h-16 w-16 place-items-center rounded-full bg-mint-50 text-3xl text-mint-600 ring-8 ring-mint-50/60">
                ✓
              </div>
              <div className="mt-4 text-xl font-bold">{t("sell.confirmed")}</div>
              <div className="mt-1 text-ink-500">{money.fmt(confirmed.amountUSD)}</div>
              <div className="mt-3 text-sm">
                {confirmed.txHash ? <TxLink hash={confirmed.txHash} label={t("sell.recorded")} /> : <span className="text-ink-500">{inRecord && !onQie ? t("sell.goingOn") : t("sell.recorded")}</span>}
              </div>
              {indexed && !member && <NameCustomer payer={indexed.payer} />}
              <Button
                className="mt-6 w-full"
                onClick={() => {
                  reset();
                  setEntry("");
                }}
              >
                {t("sell.next")}
              </Button>
            </Card>
          </div>
        ) : quick ? (
          <div key="quick" className="rise">
            <Card className="text-center">
              <div className={`mx-auto grid h-16 w-16 place-items-center rounded-full text-3xl ${quick.state === "removed" ? "bg-ink-100 text-ink-500" : "bg-violet-50 text-violet-700"}`}>{quick.state === "removed" ? "×" : "✓"}</div>
              <div className="mt-4 text-xl font-bold">{quick.state === "removed" ? t("sell.removed") : t("sell.quickSaved")}</div>
              <div className={`mt-1 font-display text-3xl font-bold ${quick.state === "removed" ? "text-ink-400 line-through" : ""}`}>{quick.label}</div>
              {quick.state !== "removed" && <p className="mt-3 text-sm text-ink-500">{t("sell.quickNote")}</p>}
              {quick.state === "waiting" && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{t("sell.quickWaiting")}</p>}
              <Button
                className="mt-6 w-full"
                onClick={() => {
                  reset();
                  setEntry("");
                }}
              >
                {t("sell.next")}
              </Button>
              {quick.state !== "removed" && (
                <Button variant="ghost" className="mt-2 w-full" loading={saving} onClick={undoQuick}>
                  {t("sell.undo")}
                </Button>
              )}
              <ErrorText error={error} />
            </Card>
          </div>
        ) : offer || (mode === "crypto" && showCryptoQr) ? (
          <div key="qr" className="rise">
            <Card className="text-center">
              <div className="text-sm text-ink-500">{mode === "cash" ? t("sell.askConfirm") : t("sell.askPay")}</div>
              <div className="mt-1 font-display text-4xl font-bold">{amountLabel}</div>
              {money.currency !== "USD" && usd ? <div className="text-sm text-ink-400">{t("sell.aboutUsd", { usd: formatUSD(usd) })}</div> : null}
              <div className="relative mx-auto mt-5 w-fit rounded-3xl bg-white p-4 shadow-lift ring-1 ring-ink-200/70">
                <QRCodeSVG value={shareUrl} size={232} level="M" fgColor="#0b0b1f" />
              </div>
              {mode === "cash" && offer && !inRecord && needsShopApproval(offer) && pending.data ? (
                <div className="mt-5 rounded-2xl bg-violet-50 p-4 text-sm text-violet-900">
                  <div className="font-semibold">The customer confirmed. Approve it in your wallet to save it on QIE.</div>
                  <Button className="mt-3 w-full" loading={approving} onClick={approveSale}>
                    Approve in wallet
                  </Button>
                  <ErrorText error={error} />
                </div>
              ) : mode === "cash" ? (
                <div className="mt-5 flex items-center justify-center gap-2 text-sm text-ink-500">
                  <Spinner className="h-3.5 w-3.5 text-violet-600" /> {t("sell.waiting")}
                </div>
              ) : null}
              <div className="mt-5 grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={reset}>
                  {t("sell.change")}
                </Button>
                <Button variant="secondary" onClick={share}>
                  {copied ? t("sell.copied") : t("sell.share")}
                </Button>
              </div>
              {mode === "cash" && (
                <Button variant="secondary" className="mt-2 w-full" loading={saving} disabled={Boolean(pending.data)} onClick={saveWithoutScan}>
                  {t("sell.cantScan")}
                </Button>
              )}
              {!pending.data && <ErrorText error={error} />}
              <p className="mt-4 text-xs leading-5 text-ink-400">
                {mode === "cash"
                  ? t("sell.cashNote")
                  : t("sell.cryptoNote")}
              </p>
            </Card>
          </div>
        ) : checking ? (
          <div key="check" className="rise">
            <Card className="text-center">
              <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-amber-50 text-3xl" aria-hidden>
                🏦
              </div>
              <h2 className="mt-4 text-xl font-bold">{t("sell.checkTitle")}</h2>
              <div className="mt-1 font-display text-4xl font-bold">{amountLabel}</div>
              <p className="mt-3 text-sm leading-6 text-ink-600">{t("sell.checkNote")}</p>
              <Button
                className="mt-6 w-full py-4 text-base"
                onClick={() => {
                  setChecking(null);
                  void checking();
                }}
              >
                {t("sell.checkYes")}
              </Button>
              <Button variant="secondary" className="mt-2 w-full py-4 text-base" onClick={() => setChecking(null)}>
                {t("sell.checkNo")}
              </Button>
            </Card>
          </div>
        ) : (
          <div key="pad" className="rise">
            <Card>
              <div className="flex items-center justify-between">
                <span className="text-sm text-ink-500">{t("sell.amount")}</span>
                <select value={money.currency} onChange={(e) => money.setCurrency(e.target.value)} className="rounded-full bg-canvas px-3 py-1 text-xs font-medium ring-1 ring-ink-200" aria-label="Currency">
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code}
                    </option>
                  ))}
                </select>
              </div>
              <div className={`mt-3 whitespace-nowrap text-right font-display font-bold tabular-nums tracking-tight ${entry.length > 10 ? "text-2xl leading-[3.75rem]" : entry.length > 7 ? "text-4xl leading-[3.75rem]" : "text-6xl"}`}>
                <span className="mr-1 text-3xl text-ink-300">{symbolFor(money.currency)}</span>
                {groupTyped(entry || "0", money.currency)}
              </div>
              <div className="h-5 text-right text-sm text-ink-400">
                {money.currency !== "USD" && usd ? t("sell.about", { usd: formatUSD(usd) }) : money.currency !== "USD" && !money.rate ? t("sell.rate") : ""}
              </div>
              {mode === "cash" && (
                <div className="mt-3 grid grid-cols-2 gap-1 rounded-full bg-canvas p-1 text-sm ring-1 ring-ink-200" role="group" aria-label={t("sell.paidBy")}>
                  {(["cash", "transfer"] as const).map((x) => (
                    <button key={x} aria-pressed={paidBy === x} onClick={() => choosePaidBy(x)} className={`rounded-full py-2 font-medium transition ${paidBy === x ? "bg-white text-ink-900 shadow-card" : "text-ink-500"}`}>
                      {x === "cash" ? t("sell.cash") : t("sell.transfer")}
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-4 grid grid-cols-3 gap-2">
                {KEYS.map((k) => (
                  <button key={k} onClick={() => press(k)} className="h-16 rounded-2xl bg-canvas text-2xl font-semibold text-ink-900 ring-1 ring-ink-200/70 transition active:scale-95 active:bg-violet-50">
                    {k}
                  </button>
                ))}
              </div>
              {mode === "crypto" && (
                <div className="mt-4">
                  <div className="text-xs font-medium text-ink-500">{t("sell.paysIn")}</div>
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    {(["qusdc", "qie"] as const).map((c) => (
                      <button
                        key={c}
                        onClick={() => setCoin(c)}
                        className={`rounded-xl border p-2.5 text-left text-sm transition ${coin === c ? "border-violet-500 bg-violet-50" : "border-ink-200"}`}
                      >
                        <div className="font-semibold">{c === "qusdc" ? "QUSDC" : "QIE"}</div>
                        <div className="text-xs text-ink-500">{c === "qusdc" ? t("sell.qusdc") : t("sell.qie")}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {mode === "cash" ? (
                <div className="mt-4 grid gap-2">
                  <Button className="w-full py-4 text-base" disabled={units === 0n || units > SAVE_CAP_UNITS || saving} loading={busy} onClick={() => afterCheck(createCashQr)}>
                    {t("sell.showQr")}
                  </Button>
                  <Button variant="secondary" className="w-full py-4 text-base" disabled={units === 0n || units > SAVE_CAP_UNITS || busy} loading={saving} onClick={() => afterCheck(saveWithoutScan)}>
                    {t("sell.quick")}
                  </Button>
                </div>
              ) : (
                <Button className="mt-4 w-full py-4 text-base" onClick={() => setShowCryptoQr(true)}>
                  {units > 0n ? t("sell.showPayQr") : t("sell.showPayQrOpen")}
                </Button>
              )}
              {units > SAVE_CAP_UNITS && mode === "cash" && <p className="mt-2 text-sm text-amber-700">{t("sell.tooBig")}</p>}
              <ErrorText error={error} />
            </Card>
          </div>
        )}
      </>
      {!member && !offer && !quick && !checking && <TeamQuestion />}
    </div>
  );
}
