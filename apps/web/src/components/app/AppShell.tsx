"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Logo } from "@/components/brand/Logo";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { useQuery } from "@tanstack/react-query";
import { useMerchant } from "@/lib/useMerchant";
import { useLang } from "@/lib/i18n";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import { CurrencySwitch } from "@/components/app/CurrencySwitch";
import { useSendWaiting } from "@/lib/quickSales";
import { useNamesBackup } from "@/lib/safe";
import { isStaffDevice, getStaffName, signOutDevice } from "@/lib/deviceKey";
import { fetchMyState, leaveTeam, setMembership, useActor, useSaveTeamSales } from "@/lib/team";

const ICONS: Record<string, ReactNode> = {
  home: <path d="M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-9.5Z" />,
  sell: <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z" />,
  sales: <path d="M4 19V9M10 19V5M16 19v-7M22 19H2" />,
  capital: <path d="M12 3v18M17 7H9.5a3 3 0 0 0 0 6h5a3 3 0 0 1 0 6H6" />,
  statements: <path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6" />,
  receipts: <path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6" />,
  today: <path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h3v3H8z" />,
  debts: <path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11M9 8h6" />,
  customers: <path d="M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19M10 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M20 19v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 5.15a3 3 0 0 1 0 5.7" />,
  backup: <path d="M12 3l8 3v6c0 4.5-3.2 7.7-8 9-4.8-1.3-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-5" />,
  poster: <path d="M6 3h12v18H6zM9 7h6M9 11h6M9 15h3" />,
  settings: <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />,
};

const NAV = [
  { href: "/dashboard", label: "nav.home", icon: "home", exact: true },
  { href: "/dashboard/today", label: "nav.today", icon: "today" },
  { href: "/sell", label: "nav.sell", icon: "sell" },
  { href: "/dashboard/sales", label: "nav.sales", icon: "sales" },
  { href: "/dashboard/customers", label: "nav.customers", icon: "customers" },
  { href: "/dashboard/debts", label: "nav.debts", icon: "debts" },
  { href: "/dashboard/capital", label: "nav.capital", icon: "capital" },
  { href: "/dashboard/statements", label: "nav.statements", icon: "statements" },
  { href: "/me/receipts", label: "nav.receipts", icon: "receipts" },
  { href: "/me/owed", label: "nav.owed", icon: "debts" },
  { href: "/poster", label: "nav.poster", icon: "poster" },
  { href: "/dashboard/pool", label: "nav.pool", icon: "capital" },
  { href: "/dashboard/backup", label: "nav.backup", icon: "backup" },
  { href: "/dashboard/settings", label: "nav.settings", icon: "settings" },
];

const MOBILE = ["/dashboard", "/dashboard/today", "/sell", "/dashboard/debts", "/dashboard/settings"];

/// Someone with no shop, looking at what they bought or are owed.
const VISITOR = ["/me/receipts", "/me/owed", "/dashboard"];

/// Pages that list sales. Capital and the pool stay in dollars, because advances
/// are paid out and repaid in dollars.
const SHOWS_SALES = ["/dashboard", "/dashboard/today", "/dashboard/sales", "/dashboard/customers", "/dashboard/debts", "/dashboard/statements", "/me/receipts", "/me/owed"];

/// A sales person's phone only ever gets Sell and Today: it has no business
/// touching settings, statements or the lending side.
const STAFF_HREFS = ["/dashboard/today", "/sell"];

function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICONS[name]}
    </svg>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? "";
  const router = useRouter();
  const { id, member, shop } = useActor();
  const m = useMerchant(shop);
  useSendWaiting(id);
  const { t } = useLang();
  const isActive = (href: string, exact?: boolean) => (exact ? path === href : path === href || path.startsWith(href + "/"));

  // Phones set up the older way, with a copy of the shop's key, still work.
  const [cashier, setCashier] = useState<{ on: boolean; name: string | null }>({ on: false, name: null });
  useEffect(() => {
    setCashier({ on: isStaffDevice(), name: getStaffName() });
  }, []);
  const staff = { isStaff: Boolean(member) || cashier.on, name: member?.name ?? cashier.name };
  useSaveTeamSales(id, m.registered && !member);
  useNamesBackup(id, m.registered && !member && !cashier.on);

  // The owner can remove someone from anywhere, so their phone keeps asking.
  const mine = useQuery({
    queryKey: ["team-me", id.address, member?.shop],
    queryFn: () => fetchMyState(id, member!.shop),
    enabled: Boolean(member && id.address),
    refetchInterval: 300_000,
    refetchOnWindowFocus: true,
  });
  const gone = member && (mine.data?.state === "removed" || mine.data?.state === "none");
  useEffect(() => {
    if (!gone) return;
    setMembership(null);
    router.replace("/join?removed=1");
  }, [gone, router]);

  // A cashier's phone only has Sell and Today in the nav, but typing another
  // dashboard URL directly would otherwise still get there, so this also
  // guards by the actual path, not just by what's clickable.
  useEffect(() => {
    if (!staff.isStaff) return;
    const allowed = STAFF_HREFS.some((h) => path === h || path.startsWith(h + "/"));
    if (!allowed) router.replace("/dashboard/today");
  }, [staff.isStaff, path, router]);

  const nav = staff.isStaff ? NAV.filter((n) => STAFF_HREFS.includes(n.href)) : NAV;
  const visitor = path.startsWith("/me/") && !m.loading && !m.registered;
  const mobileHrefs = staff.isStaff ? STAFF_HREFS : visitor ? VISITOR : MOBILE;

  function endShift() {
    if (!window.confirm(t("tm.leaveAsk"))) return;
    if (member) {
      // Their own key and receipts stay on the phone. Only the shop goes.
      void leaveTeam(id, member.shop).catch(() => undefined);
      setMembership(null);
    } else signOutDevice();
    router.push("/");
  }

  return (
    <div className="min-h-screen bg-canvas">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-ink-200/70 bg-white lg:flex">
        <div className="flex h-16 items-center px-5">
          <Link prefetch={false} href="/" aria-label="Veriga home">
            <Logo size="sm" />
          </Link>
        </div>
        {staff.isStaff ? (
          <div className="mx-3 mb-3 rounded-xl bg-violet-50 p-3 ring-1 ring-violet-200/60">
            <div className="text-xs font-medium uppercase tracking-wide text-violet-500">{t("tm.mode")}</div>
            <div className="truncate text-sm font-semibold text-violet-900">{staff.name ?? "Staff"}</div>
          </div>
        ) : (
          m.registered && (
            <div className="mx-3 mb-3 rounded-xl bg-canvas p-3 ring-1 ring-ink-200/60">
              <div className="truncate text-sm font-semibold text-ink-900">{m.profile.name}</div>
              <div className="truncate text-xs text-ink-500">{m.qieName ?? (id.mode === "device" ? "Phone key" : "QIE Wallet")}</div>
            </div>
          )
        )}
        <nav className="flex-1 space-y-0.5 px-3">
          {nav.map((n) => (
            <Link
              key={n.href}
              prefetch={STAFF_HREFS.includes(n.href) ? undefined : false}
              href={n.href}
              className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${isActive(n.href, n.exact) ? "bg-violet-50 text-violet-800" : "text-ink-600 hover:bg-ink-100 hover:text-ink-900"}`}
            >
              <Icon name={n.icon} />
              {t(n.label)}
            </Link>
          ))}
        </nav>
        <div className="space-y-2 border-t border-ink-200/70 p-3">
          {staff.isStaff ? (
            <button onClick={endShift} className="block w-full rounded-lg px-3 py-2 text-left text-sm text-ink-500 hover:bg-ink-100">
              {t("tm.leave")}
            </button>
          ) : (
            <>
              {m.registered && id.address && (
                <Link prefetch={false} href={`/m/${m.qieName ?? id.address}`} className="flex items-center justify-between rounded-lg px-3 py-2 text-sm text-ink-600 hover:bg-ink-100">
                  Public profile <span>↗</span>
                </Link>
              )}
              <Link prefetch={false} href="/" className="block rounded-lg px-3 py-2 text-sm text-ink-500 hover:bg-ink-100">
                Back to the Veriga site
              </Link>
            </>
          )}
        </div>
      </aside>

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 border-b border-ink-200/70 bg-white/85 backdrop-blur-xl">
          <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6">
            <Link prefetch={false} href="/" className="lg:hidden" aria-label="Veriga home">
              <Logo size="sm" />
            </Link>
            <div className="hidden text-sm text-ink-500 lg:block">
              {staff.isStaff ? `${t("tm.mode")}: ${staff.name ?? ""}` : t(nav.find((n) => isActive(n.href, n.exact))?.label ?? "Veriga")}
            </div>
            <div className="flex items-center gap-2">
              <LanguageSwitch />
              <Link href="/sell" className="hidden rounded-full bg-brand px-4 py-2 text-sm font-semibold text-white shadow-glow sm:inline-flex">
                {t("nav.record")}
              </Link>
              {staff.isStaff ? (
                <button onClick={endShift} className="rounded-full bg-white px-3 py-2 text-sm font-semibold ring-1 ring-ink-200 lg:hidden">
                  {t("tm.leave")}
                </button>
              ) : (
                <ConnectWalletButton compact />
              )}
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 pb-28 pt-6 sm:px-6 lg:pb-12">
          {SHOWS_SALES.includes(path) && (m.registered || path.startsWith("/me/")) && <CurrencySwitch className="mb-5" />}
          {children}
        </main>
      </div>

      <nav className="fixed inset-x-0 bottom-0 z-30 grid border-t border-ink-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" style={{ gridTemplateColumns: `repeat(${mobileHrefs.length}, minmax(0, 1fr))` }}>
        {NAV.filter((n) => mobileHrefs.includes(n.href)).map((n) => (
          <Link key={n.href} prefetch={STAFF_HREFS.includes(n.href) ? undefined : false} href={n.href} className={`flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium ${isActive(n.href, n.exact) ? "text-violet-700" : "text-ink-500"}`}>
            <Icon name={n.icon} />
            {t(n.label)}
          </Link>
        ))}
      </nav>
    </div>
  );
}
