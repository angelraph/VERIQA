"use client";

/// Sharing helpers. WhatsApp is how market traders talk, so every place a
/// person might pass Veriga on gets a one-tap WhatsApp button.

export function siteOrigin(): string {
  return typeof window !== "undefined" ? window.location.origin : "https://veriga.xyz";
}

export function whatsappUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/// Opens WhatsApp with the message ready. The person picks the chat and sends it.
export function openWhatsApp(text: string) {
  window.open(whatsappUrl(text), "_blank", "noopener");
}

/// Opens the phone's share sheet when there is one, otherwise WhatsApp.
export async function shareText(text: string, url?: string): Promise<void> {
  const full = url ? `${text} ${url}` : text;
  if (typeof navigator !== "undefined" && "share" in navigator) {
    try {
      await navigator.share({ text, url });
      return;
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
    }
  }
  window.open(whatsappUrl(full), "_blank", "noopener");
}

/// The referral link: a shop that signs up through it credits the shop whose
/// customer screen or link it came from.
export function joinLink(refWallet?: string | null): string {
  return `${siteOrigin()}/onboard${refWallet ? `?ref=${refWallet}` : ""}`;
}

const REF_KEY = "veriga.ref.v1";

/// Remembers which shop introduced this phone to Veriga, so the credit still
/// goes to them if the person signs up later from the home page.
export function rememberReferrer(wallet: string | null | undefined) {
  if (!wallet || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) return;
  try {
    if (!localStorage.getItem(REF_KEY)) localStorage.setItem(REF_KEY, wallet);
  } catch {
    // private mode: nothing to remember
  }
}

export function storedReferrer(): string | null {
  try {
    const v = localStorage.getItem(REF_KEY);
    return v && /^0x[0-9a-fA-F]{40}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}
