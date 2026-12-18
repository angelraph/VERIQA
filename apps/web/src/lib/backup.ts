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
  if (passcode.length < 6) return "Use at least 6 characters.";
  if (/^(\d)\1+$/.test(passcode) || ["123456", "654321", "000000", "password"].includes(passcode.toLowerCase())) return "That passcode is too easy to guess.";
  return null;
}

export async function sealKey(privateKey: `0x${string}`, passcode: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(passcode, salt, ITERATIONS);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(privateKey)));
  return [PREFIX, String(ITERATIONS), b64u(salt), b64u(iv), b64u(ct)].join(".");
}

export function looksLikeBackup(s: string): boolean {
  return s.trim().startsWith(`${PREFIX}.`);
}

export async function openBackup(blob: string, passcode: string): Promise<`0x${string}`> {
  const parts = blob.trim().split(".");
  if (parts.length !== 5 || parts[0] !== PREFIX) throw new Error("That isn't a Veriga backup.");
  const [, iter, salt, iv, ct] = parts;
  try {
    const key = await derive(passcode, unb64u(salt), Number(iter));
    const plain = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, key, unb64u(ct)));
    if (!/^0x[0-9a-fA-F]{64}$/.test(plain)) throw new Error();
    return plain as `0x${string}`;
  } catch {
    throw new Error("Wrong passcode, or the backup was copied incompletely.");
  }
}

export function restoreLink(blob: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "https://veriga.xyz";
  return `${origin}/restore#${blob}`;
}

/// Same backup blob, but tagged with a cashier's name so /restore sets this
/// phone up in cashier mode instead of as a full replacement of the owner's
/// own phone.
export function staffJoinLink(blob: string, staffName: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "https://veriga.xyz";
  return `${origin}/restore#${blob}&staff=${encodeURIComponent(staffName.trim().slice(0, 40))}`;
}
