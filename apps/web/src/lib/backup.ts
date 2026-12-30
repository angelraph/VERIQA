"use client";

/// Encrypted shop backup. The phone key is sealed with a passcode the owner
/// chooses (AES-GCM, key from PBKDF2-SHA256), so the backup file or QR can be
/// kept anywhere: without the passcode it is useless. Restoring on a new phone
/// is: scan the QR (it opens /restore), type the passcode, done.
const PREFIX = "vb1";
const ITERATIONS = 600_000;

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function derive(passcode: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export function passcodeProblem(passcode: string): string | null {
  if (passcode.length < 8) return "Use at least 8 characters.";
  // The backup travels by email and WhatsApp, so a plain number is too easy to try out.
  if (/^\d+$/.test(passcode)) return "Add some letters too. Numbers alone are easy to guess.";
  if (/^(.)\1+$/.test(passcode) || /^(password|veriga|qwerty)\d*$/i.test(passcode)) return "That passcode is too easy to guess.";
  return null;
}

export async function sealKey(privateKey: `0x${string}`, passcode: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(passcode, salt, ITERATIONS);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(privateKey)));
  return [PREFIX, String(ITERATIONS), b64u(salt), b64u(iv), b64u(ct)].join(".");
}

/// Finds the backup in whatever the owner has: the link, the code, the whole
/// saved file, or a message where the link was broken over several lines.
export function findBackup(text: string): string | null {
  return text.replace(/\s+/g, "").match(/vb1\.\d{4,7}\.[\w-]{22}\.[\w-]{16}\.[\w-]{110}/)?.[0] ?? null;
}

/// The raw key from Settings, for owners who wrote that down instead.
export function findRawKey(text: string): `0x${string}` | null {
  const k = text.trim().match(/^(?:0x)?([0-9a-fA-F]{64})$/)?.[1];
  return k ? `0x${k}` : null;
}

export async function openBackup(blob: string, passcode: string): Promise<`0x${string}`> {
  const parts = blob.trim().split(".");
  const [, iter, salt, iv, ct] = parts;
  if (parts.length !== 5 || parts[0] !== PREFIX || !(Number(iter) >= 1000 && Number(iter) <= 5_000_000)) throw new Error("rs.notBackup");
  try {
    const key = await derive(passcode, unb64u(salt), Number(iter));
    const plain = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, key, unb64u(ct)));
    if (!/^0x[0-9a-fA-F]{64}$/.test(plain)) throw new Error();
    return plain as `0x${string}`;
  } catch {
    throw new Error("rs.wrongPass");
  }
}

export function restoreLink(blob: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "https://veriga.xyz";
  return `${origin}/restore#${blob}`;
}

/// A backup only counts once it has left this screen. Making one and closing
/// the page saves nothing.
const SAVED = "veriga.backupSaved.v2";

export function markBackupSaved(address: string) {
  try {
    localStorage.setItem(SAVED, JSON.stringify({ address: address.toLowerCase(), at: new Date().toISOString() }));
  } catch {
    // Private browsing: the reminder just shows again.
  }
}

export function backupSavedAt(address: string): Date | null {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED) ?? "null");
    return v?.address === address.toLowerCase() ? new Date(v.at) : null;
  } catch {
    return null;
  }
}

/// Proves to Veriga that someone knows the passcode, without sending it. It is
/// made differently from the key that opens the backup, so it can't open it.
export async function lockFor(passcode: string, address: string): Promise<string> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const salt = new TextEncoder().encode(`veriga-safe-v1:${address.toLowerCase()}`);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, base, 256);
  return Array.from(new Uint8Array(bits), (x) => x.toString(16).padStart(2, "0")).join("");
}
