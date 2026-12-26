"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { hasDeviceKey } from "@/lib/deviceKey";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

declare global {
  interface Window {
    __verigaInstall?: InstallPromptEvent | null;
  }
}

/// Registers the service worker, which keeps the app opening on a weak network.
export function useServiceWorker() {
  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);
}

type Phone = "ios" | "ios-inapp" | "android-inapp" | "other";

function phoneKind(): Phone {
  const ua = navigator.userAgent;
  const inApp = /FBAN|FBAV|Instagram|Twitter|TikTok|musical_ly|Line\/|; wv\)/i.test(ua);
  if (/iphone|ipad|ipod/i.test(ua)) return inApp ? "ios-inapp" : "ios";
  return /android/i.test(ua) && inApp ? "android-inapp" : "other";
}

const subscribe = (l: () => void) => {
  window.addEventListener("veriga-install", l);
  return () => window.removeEventListener("veriga-install", l);
};

function useInstall() {
  const offer = useSyncExternalStore(subscribe, () => window.__verigaInstall ?? null, () => null);
  const [phone, setPhone] = useState<Phone | null>(null);
  useEffect(() => {
    const installed = window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    if (!installed) setPhone(phoneKind());
  }, []);
  async function install() {
    if (!offer) return false;
    await offer.prompt();
    const { outcome } = await offer.userChoice;
    window.__verigaInstall = null; // the browser lets each offer be used once
    window.dispatchEvent(new Event("veriga-install"));
    return outcome === "accepted";
  }
  return { offer, phone, install, available: Boolean(phone && (offer || phone !== "other")) };
}

/// What to do where the browser has no install button of its own.
function Steps({ phone }: { phone: Phone | null }) {
  if (phone === "android-inapp") {
    const { host, pathname } = window.location;
    return (
      <a href={`intent://${host}${pathname}#Intent;scheme=https;package=com.android.chrome;end`} className="block rounded-full bg-brand py-3 text-center font-semibold text-white shadow-glow">
        Open in Chrome to install
      </a>
    );
  }
  if (phone === "ios-inapp") return <p className="text-sm text-ink-600">Open this page in Safari first. Then tap Share and choose &quot;Add to Home Screen&quot;.</p>;
  return (
    <div className="space-y-2 text-sm text-ink-600">
      <p>
        <b>1.</b> Tap the Share button in Safari.
      </p>
      <p>
        <b>2.</b> Choose &quot;Add to Home Screen&quot;, then Add.
      </p>
      {hasDeviceKey() && (
        <p className="rounded-xl bg-amber-50 p-3 text-amber-900">
          This iPhone already has a Veriga key in Safari, and the app starts empty. Back up in Settings first, then open your backup inside the app.
        </p>
      )}
    </div>
  );
}

/// Someone in the middle of confirming, paying or restoring is never interrupted.
const BUSY_PAGES = /^\/(c|d|pay|restore|onboard|poster)(\/|$)/;
const LATER = "veriga.installLater";

/// Offers the app on each visit until it is installed. Browsers don't let a
/// website install itself, so one tap is always needed.
export function InstallPopup() {
  const path = usePathname() ?? "/";
  const { offer, phone, install, available } = useInstall();
  const [later, setLater] = useState(true);
  useEffect(() => {
    try {
      setLater(sessionStorage.getItem(LATER) === "1");
    } catch {
      setLater(false);
    }
  }, []);
  function close() {
    setLater(true);
    try {
      sessionStorage.setItem(LATER, "1");
    } catch {
      // Private browsing: it may show again on the next page.
    }
  }
  if (!available || later || BUSY_PAGES.test(path)) return null;
  return (
    <div role="dialog" aria-label="Install Veriga" className="fixed inset-x-3 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-50 mx-auto max-w-sm rounded-3xl bg-white p-5 shadow-lift ring-1 ring-ink-200 lg:bottom-6 lg:left-auto lg:right-6 lg:mx-0">
      <div className="flex items-start gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/icon-192.png" alt="" width={48} height={48} className="h-12 w-12 rounded-2xl" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-ink-900">Get the Veriga app</div>
          <p className="mt-0.5 text-sm text-ink-500">Opens from your home screen. No app store, and it takes a few seconds.</p>
        </div>
        <button onClick={close} aria-label="Not now" className="-mr-1 -mt-1 grid h-9 w-9 place-items-center rounded-full text-xl text-ink-400 hover:bg-ink-100">
          ×
        </button>
      </div>
      <div className="mt-4">
        {offer ? (
          <button onClick={() => void install().then(close, close)} className="w-full rounded-full bg-brand py-3 font-semibold text-white shadow-glow">
            Install
          </button>
        ) : (
          <Steps phone={phone} />
        )}
      </div>
    </div>
  );
}

/// The same offer as a button, for someone who closed the popup.
export function InstallApp({ className = "" }: { className?: string }) {
  const { offer, phone, install, available } = useInstall();
  const [steps, setSteps] = useState(false);
  if (!available) return null;
  return (
    <div className={className}>
      <button
        onClick={() => (offer ? void install() : setSteps((v) => !v))}
        className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-semibold ring-1 ring-ink-200 hover:ring-violet-300"
      >
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
          <path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 14v2h12v-2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Install app
      </button>
      {steps && (
        <div className="mt-3 max-w-xs">
          <Steps phone={phone} />
        </div>
      )}
    </div>
  );
}
