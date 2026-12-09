import { db } from "../db";

/// Web push for sale alerts. Off unless VAPID keys are set, so local runs and
/// tests never try to reach a push service.
export function pushConfigured(): boolean {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

export function vapidPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY?.trim() || null;
}

let configured = false;
async function webpush() {
  const mod = (await import("web-push")).default;
  if (!configured) {
    mod.setVapidDetails(process.env.VAPID_SUBJECT?.trim() || "https://veriga.xyz", process.env.VAPID_PUBLIC_KEY!.trim(), process.env.VAPID_PRIVATE_KEY!.trim());
    configured = true;
  }
  return mod;
}

export interface PushMessage {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

/// Sends to every phone the shop subscribed. Dead subscriptions (the phone
/// uninstalled or revoked permission) are removed. Never throws, and gives up
/// after a few seconds so a slow push service can't hold up a sale.
export async function notifyMerchant(merchantWallet: string, msg: PushMessage, timeoutMs = 4000): Promise<number> {
  if (!pushConfigured()) return 0;
  const work = (async () => {
    // Wallets are always stored checksummed (getAddress), so an exact match works.
    const subs = await db.pushSub.findMany({ where: { merchantWallet } });
    if (subs.length === 0) return 0;
    const wp = await webpush();
    let sent = 0;
    await Promise.all(
      subs.map(async (s) => {
        try {
          await wp.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 3600 });
          sent++;
        } catch (e) {
          const code = (e as { statusCode?: number }).statusCode;
          if (code === 404 || code === 410) await db.pushSub.delete({ where: { endpoint: s.endpoint } }).catch(() => undefined);
        }
      })
    );
    return sent;
  })().catch(() => 0);
  return Promise.race([work, new Promise<number>((r) => setTimeout(() => r(0), timeoutMs))]);
}
