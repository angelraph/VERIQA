import type { Request } from "express";
import { BaseError, HttpRequestError, TimeoutError } from "viem";
import { later } from "./background";
import { db } from "./db";
import { logError } from "./log";
import { pollOnce } from "./poller";
import { PrismaRepository } from "./prismaRepository";

/// Serverless replacement for an always-on poller. A read starts a catch-up on any
/// new Veriga events since the last block indexed.
///
/// - Behind the scenes: the reader gets what is saved already, at once.
/// - Throttled: at most one catch-up every few seconds per instance.
/// - Locked: a row in IndexerState acts as a lease, so two instances never
///   index at the same time. A stale lease (crashed instance) expires.
/// - Bounded: where the server can't keep working after it answers, a request
///   waits at most `maxWaitMs`.
const MIN_INTERVAL_MS = 45_000;
const LEASE_MS = 25_000;
const LOCK_KEY = "syncLease";

let lastRun = 0;
let inflight: Promise<void> | null = null;
const repo = new PrismaRepository();

export async function acquireLease(now: number, key = LOCK_KEY, ms = LEASE_MS): Promise<boolean> {
  await db.indexerState.upsert({ where: { key }, update: {}, create: { key, lastBlock: "0" } });
  const row = await db.indexerState.findUnique({ where: { key } });
  const held = Number(row?.lastBlock ?? "0");
  if (held > now - ms) return false;
  // Compare-and-set: only one instance can move the lease from the value it read.
  const res = await db.indexerState.updateMany({ where: { key, lastBlock: row?.lastBlock ?? "0" }, data: { lastBlock: String(now) } });
  return res.count === 1;
}

export async function releaseLease(key = LOCK_KEY): Promise<void> {
  await db.indexerState.update({ where: { key }, data: { lastBlock: "0" } }).catch(() => undefined);
}

export async function syncNow(): Promise<{ ran: boolean }> {
  const now = Date.now();
  if (!(await acquireLease(now))) return { ran: false };
  try {
    await pollOnce(repo);
    return { ran: true };
  } finally {
    await releaseLease();
  }
}

/// QIE being slow for a moment is not a fault: the next catch-up picks up from the
/// same block. The status page shows it if Veriga really falls behind.
export const isNetworkHiccup = (err: unknown) => err instanceof BaseError && Boolean(err.walk((e) => e instanceof TimeoutError || e instanceof HttpRequestError));

export async function syncIfStale(req?: Request, maxWaitMs = 800): Promise<void> {
  if (process.env.SYNC_ON_REQUEST !== "1") return;
  if (Date.now() - lastRun < MIN_INTERVAL_MS && !inflight) return;
  if (!inflight) {
    inflight = syncNow()
      .then(() => undefined)
      .catch((err) => (isNetworkHiccup(err) ? console.warn("[sync] QIE was slow, trying again later") : logError("sync", err)))
      .finally(() => {
        lastRun = Date.now();
        inflight = null;
      });
  }
  if (later(req, inflight)) return;
  await Promise.race([inflight, new Promise((r) => setTimeout(r, maxWaitMs))]);
}
