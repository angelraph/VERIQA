import type { RequestHandler, Router } from "express";
import { db } from "./db";
import { RateLimiter } from "./relayer/policy";

/// Error log and action history, kept in the database because files don't
/// survive on serverless hosting. Two rules: nothing private is ever saved,
/// and a logging problem never breaks or holds up the real request.

const MAX_WAIT_MS = 1_000;
const errorBudget = new RateLimiter(60, 60_000);
const refusalBudget = new RateLimiter(60, 60_000);

/// Strips anything that could be a key, signature, name, email or amount typed
/// by a person. Database errors can echo the values of a query, so quoted text
/// always goes.
export function clean(raw: unknown, max = 300): string {
  let s = String(raw ?? "").trim();
  // Prisma prints the whole query first and the actual problem last.
  if (/^Invalid `/.test(s)) s = s.split("\n").filter((l) => l.trim()).pop() ?? "";
  return s
    .slice(0, 5_000)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link]")
    .replace(/"[^"]*"|'[^']*'/g, "[text]")
    .replace(/\S+@\S+\.\S+/g, "[email]")
    .replace(/\b(0x)?[0-9a-f]{16,}\b/gi, "[id]")
    .replace(/\d{5,}/g, "[number]")
    .replace(/\s+/g, " ")
    .slice(0, max);
}

/// A page or API path without its query, hash or long ids.
export function cleanPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/")) return null;
  return raw.split(/[?#]/)[0].replace(/(0x)?[0-9a-f]{16,}/gi, "[id]").replace(/[^\w\-./[\]]/g, "").slice(0, 120);
}

function within(p: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<void>((r) => (timer = setTimeout(r, MAX_WAIT_MS)));
  return Promise.race([p.then(() => undefined, () => undefined), limit]).finally(() => clearTimeout(timer));
}

export async function logError(source: string, err: unknown, path?: unknown): Promise<void> {
  const e = err as { name?: string; code?: string; message?: string } | undefined;
  const message = clean([e?.name, e?.code, clean(e?.message ?? err)].filter(Boolean).join(" "));
  console.error(`[${source}]`, message);
  if (!errorBudget.take(source)) return;
  await within(Promise.resolve().then(() => db.errorLog.create({ data: { source: source.slice(0, 40), message, path: cleanPath(path) } })));
}

const str = (v: unknown, pattern: RegExp) => (typeof v === "string" && pattern.test(v) ? v : null);
const WALLET = /^0x[0-9a-fA-F]{40}$/;
const REF = /^(0x)?[0-9a-fA-F]{32,64}$/;

/// What a request was trying to do, from its path and signed action name.
/// Null for requests that only read.
export function describeAction(path: string, body: any, reply: any): { action: string; wallet: string | null; ref: string | null } | null {
  const b = body ?? {};
  if (path === "/api/relay/sale") return { action: "sale.record", wallet: str(b.merchant, WALLET), ref: str(b.saleRef, REF) };
  if (path === "/api/relay/pending") return { action: "sale.confirm", wallet: str(b.merchant, WALLET), ref: str(b.saleRef, REF) };
  if (path === "/api/relay/gas") return { action: "gas.topup", wallet: str(b.address, WALLET), ref: str(reply?.txHash, REF) };
  if (path === "/api/relay/forward") return { action: `chain.${str(reply?.call, /^\w{1,40}$/) ?? "call"}`, wallet: str(b.from, WALLET), ref: str(reply?.txHash, REF) };
  if (!path.startsWith("/api/growth/")) return null;
  const action = str(b.action, /^[a-z]{2,20}\.[a-z]{2,20}$/);
  if (!action || action.endsWith(".list")) return null;
  let id: unknown;
  try {
    id = JSON.parse(b.payload).id;
  } catch {
    id = null;
  }
  return { action, wallet: str(b.signer, WALLET), ref: str(id, REF) };
}

/// Records every request that changes something, whether it worked or was
/// refused, just before the answer goes out. (After the answer, a serverless
/// function can be frozen before it saves anything.)
export const actionHistory: RequestHandler = (req, res, next) => {
  if (req.method !== "POST") return next();
  const path = req.originalUrl.split("?")[0];
  const send = res.json.bind(res);
  res.json = (reply: any) => {
    const status = res.statusCode;
    const ok = status < 400;
    const what = describeAction(path, req.body, reply);
    if (!what || (!ok && !refusalBudget.take("all"))) return send(reply);
    const data = {
      action: what.action,
      ok,
      status,
      // On a bad signature nobody has proven who they are.
      wallet: status === 401 ? null : what.wallet?.toLowerCase() ?? null,
      ref: what.ref?.toLowerCase() ?? null,
      reason: ok ? null : clean(reply?.error, 160),
    };
    void within(Promise.resolve().then(() => db.actionLog.create({ data }))).then(() => send(reply));
    return res;
  };
  next();
};

/// Express 4 ignores a rejected async route: the phone would wait until the
/// function times out. This hands the error to the error handler instead.
export function catchAsync(router: Router): Router {
  for (const layer of router.stack as any[]) {
    for (const h of layer.route?.stack ?? []) {
      const original = h.handle;
      h.handle = (req: any, res: any, next: any) => {
        try {
          Promise.resolve(original(req, res, next)).catch(next);
        } catch (e) {
          next(e);
        }
      };
    }
  }
  return router;
}

export async function countRecentErrors(now = new Date()): Promise<number> {
  return db.errorLog.count({ where: { at: { gte: new Date(now.getTime() - 86_400_000) } } });
}

export async function deleteOldErrors(now = new Date()): Promise<number> {
  return (await db.errorLog.deleteMany({ where: { at: { lt: new Date(now.getTime() - 30 * 86_400_000) } } })).count;
}
