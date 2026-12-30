"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { encodeFunctionData } from "viem";
import { merchantRegistryAbi } from "@veriga/shared";
import { useIdentity } from "@/lib/identity";
import { useMerchant } from "@/lib/useMerchant";
import { encodeProfile } from "@/lib/api";
import { ADDR, isDeployed } from "@/lib/config";
import { CURRENCIES, useCurrency } from "@/lib/money";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { Button, Card, ErrorText, Badge } from "@/components/ui";
import { useLang } from "@/lib/i18n";
import { LanguageSwitch } from "@/components/LanguageSwitch";

import { CategoryPicker, ALL_CATEGORIES } from "@/components/app/CategoryPicker";
import { rememberReferrer, storedReferrer } from "@/lib/share";

export default function OnboardPage() {
  const router = useRouter();
  const id = useIdentity();
  const m = useMerchant(id.address);
  const [currency, setCurrency] = useCurrency();
  const { t } = useLang();
  const [name, setName] = useState("");
  const [category, setCategory] = useState(ALL_CATEGORIES[0]);
  const [city, setCity] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [ref, setRef] = useState<string | null>(null);

  // ?ref=<shop wallet> comes from another shop's customer screen or shared link.
  useEffect(() => {
    rememberReferrer(new URLSearchParams(window.location.search).get("ref"));
    setRef(storedReferrer());
  }, []);

  async function register() {
    setError(null);
    setBusy(true);
    try {
      if (!id.mode) id.createDevice();
      const data = encodeFunctionData({
        abi: merchantRegistryAbi,
        functionName: "registerMerchant",
        args: [encodeProfile({ name: name.trim(), category, city: city.trim(), currency, ...(ref && ref.toLowerCase() !== id.address?.toLowerCase() ? { ref } : {}) })],
      });
      await id.send(ADDR.registry, data);
      m.refetch();
      router.push("/sell");
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  if (!isDeployed) return <Card>This deployment isn&apos;t connected to the Veriga contracts yet.</Card>;

  if (m.registered) {
    return (
      <Card className="text-center">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-mint-50 text-2xl text-mint-600">✓</div>
        <h1 className="mt-4 text-2xl font-bold">{t("onb.done", { shop: m.profile.name })}</h1>
        <p className="mt-2 text-ink-500">{t("onb.doneBody")}</p>
        <div className="mt-6 grid grid-cols-2 gap-2">
          <Link href="/sell" className="rounded-full bg-brand py-3 font-semibold text-white shadow-glow">
            {t("nav.record")}
          </Link>
          <Link href="/dashboard" className="rounded-full bg-white py-3 font-semibold ring-1 ring-ink-200">
            {t("nav.home")}
          </Link>
        </div>
      </Card>
    );
  }

  const step = id.mode ? 2 : 1;

  return (
    <div className="space-y-5">
      <div>
        <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
          <span className={`h-1.5 w-8 rounded-full ${step >= 1 ? "bg-brand" : "bg-ink-200"}`} />
          <span className={`h-1.5 w-8 rounded-full ${step >= 2 ? "bg-brand" : "bg-ink-200"}`} />
          <span className="ml-1">{t("onb.step", { n: step })}</span>
        </div>
        <div className="mt-4 flex items-start justify-between gap-3">
          <h1 className="text-3xl font-bold">{t("onb.title")}</h1>
          <LanguageSwitch />
        </div>
        <p className="mt-1 text-ink-500">{t("onb.sub")}</p>
      </div>
      <Link href="/restore" className="flex items-center justify-between gap-3 rounded-2xl bg-white p-4 text-left text-sm ring-1 ring-ink-200 transition hover:ring-violet-300">
        <span>
          <span className="block font-semibold text-ink-900">{t("rs.lost")}</span>
          <span className="text-ink-500">{t("rs.dontOpen")}</span>
        </span>
        <span className="shrink-0 font-semibold text-violet-700">{t("rs.lostGo")} ›</span>
      </Link>
      <Link href="/join" className="block rounded-2xl bg-violet-50 p-4 text-sm font-medium text-violet-900 ring-1 ring-violet-200/60">
        {t("tm.workHere")} <span className="underline">{t("tm.workJoin")}</span>
      </Link>

      <Card>
        <div className="text-sm font-semibold">{t("onb.how")}</div>
        <div className="mt-3 grid gap-2">
          <button
            onClick={() => id.createDevice()}
            aria-label="Use this phone, no wallet and no fees"
            className={`rounded-2xl p-4 text-left ring-1 transition ${id.mode === "device" ? "bg-violet-50 ring-2 ring-violet-500" : "ring-ink-200 hover:ring-ink-300"}`}
          >
            <div className="flex items-center justify-between gap-2 font-semibold">
              {t("onb.phone")} <Badge tone="violet">{t("onb.phoneTag")}</Badge>
            </div>
            <div className="mt-1 text-sm text-ink-500">{t("onb.phoneBody")}</div>
          </button>
          <div className={`rounded-2xl p-4 ring-1 transition ${id.mode === "wallet" ? "bg-violet-50 ring-2 ring-violet-500" : "ring-ink-200"}`}>
            <div className="flex items-center justify-between gap-2 font-semibold">
              QIE Wallet <ConnectWalletButton compact />
            </div>
            <div className="mt-1 text-sm text-ink-500">{t("onb.walletBody")}</div>
          </div>
        </div>
      </Card>

      <Card>
        <label className="block text-sm font-medium text-ink-700">
          {t("onb.name")}
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={t("onb.namePh")} className="input mt-1.5" />
        </label>
        <div className="mt-4 block text-sm font-medium text-ink-700">
          {t("onb.what")}
          <CategoryPicker value={category} onChange={setCategory} className="input mt-1.5" />
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-ink-700">
            {t("onb.city")}
            <input value={city} onChange={(e) => setCity(e.target.value)} maxLength={40} placeholder={t("onb.cityPh")} className="input mt-1.5" />
          </label>
          <label className="block text-sm font-medium text-ink-700">
            {t("onb.currency")}
            <select value={currency} onChange={(e) => setCurrency(e.target.value)} className="input mt-1.5">
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code}, {c.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <Button onClick={register} loading={busy} disabled={name.trim().length < 2} className="mt-6 w-full py-3.5 text-base">
          {busy ? t("onb.opening") : t("onb.open")}
        </Button>
        <ErrorText error={error} />
        <p className="mt-3 text-xs text-ink-400">
          {t("onb.public")}
        </p>
      </Card>
    </div>
  );
}
