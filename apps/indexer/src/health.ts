import { formatEther, parseEther } from "viem";

/// Public health report for the status page. Everything here is safe to show
/// anyone: block numbers, a public wallet address and its balance, and times.
/// No keys, no connection strings, no error stacks.

export type Level = "ok" | "warn" | "down";

export interface HealthInputs {
  dbOk: boolean;
  indexedTo: bigint | null;
  chainHead: bigint | null;
  /// Relayer wallet address, or null when relaying is not configured.
  relayer: string | null;
  relayerBalanceWei: bigint | null;
  lastSaleAt: Date | null;
  lowBalanceWei: bigint;
  errorsLastDay?: number | null;
  now: Date;
}

export interface HealthReport {
  ok: boolean;
  checkedAt: string;
  db: { ok: boolean; level: Level };
  sync: { level: Level; indexedTo: string | null; chainHead: string | null; blocksBehind: number | null };
  relayer: { level: Level; enabled: boolean; address: string | null; balanceQIE: string | null; lowThresholdQIE: string };
  lastSale: { at: string | null; minutesAgo: number | null };
  /// How many errors were logged in the last 24 hours. The count only.
  errorsLastDay: number | null;
  // Kept for older callers of /api/health?deep.
  chainHead: string | null;
  indexedTo: string | null;
  blocksBehind: number | null;
}

/// Blocks behind the chain head before sync counts as slow, then as stalled.
// QIE makes about 16 blocks a minute and the background sync runs every 30
// minutes, so up to about 500 behind is normal when nobody is using the app.
export const SYNC_WARN_BLOCKS = 750;
export const SYNC_DOWN_BLOCKS = 2_000;
export const DEFAULT_LOW_BALANCE_QIE = "0.05";

export function lowBalanceWei(raw = process.env.RELAYER_LOW_BALANCE_QIE): bigint {
  try {
    const v = parseEther((raw ?? "").trim() || DEFAULT_LOW_BALANCE_QIE);
    return v > 0n ? v : parseEther(DEFAULT_LOW_BALANCE_QIE);
  } catch {
    return parseEther(DEFAULT_LOW_BALANCE_QIE);
  }
}

export function assessHealth(i: HealthInputs): HealthReport {
  const blocksBehind = i.indexedTo !== null && i.chainHead !== null ? Math.max(0, Number(i.chainHead - i.indexedTo)) : null;
  const syncLevel: Level =
    blocksBehind === null ? "down" : blocksBehind < SYNC_WARN_BLOCKS ? "ok" : blocksBehind < SYNC_DOWN_BLOCKS ? "warn" : "down";

  // Below the threshold is a warning; below a tenth of it, sponsored
  // transactions are about to start failing.
  let relayerLevel: Level = "down";
  if (i.relayer && i.relayerBalanceWei !== null) {
    relayerLevel = i.relayerBalanceWei >= i.lowBalanceWei ? "ok" : i.relayerBalanceWei >= i.lowBalanceWei / 10n ? "warn" : "down";
  } else if (i.relayer) {
    relayerLevel = "warn"; // configured, but the balance could not be read right now
  }

  const dbLevel: Level = i.dbOk ? "ok" : "down";
  const minutesAgo = i.lastSaleAt ? Math.max(0, Math.floor((i.now.getTime() - i.lastSaleAt.getTime()) / 60_000)) : null;

  return {
    ok: dbLevel === "ok" && syncLevel !== "down" && relayerLevel !== "down",
    checkedAt: i.now.toISOString(),
    db: { ok: i.dbOk, level: dbLevel },
    sync: { level: syncLevel, indexedTo: i.indexedTo?.toString() ?? null, chainHead: i.chainHead?.toString() ?? null, blocksBehind },
    relayer: {
      level: relayerLevel,
      enabled: i.relayer !== null,
      address: i.relayer,
      balanceQIE: i.relayerBalanceWei === null ? null : formatEther(i.relayerBalanceWei),
      lowThresholdQIE: formatEther(i.lowBalanceWei),
    },
    lastSale: { at: i.lastSaleAt?.toISOString() ?? null, minutesAgo },
    errorsLastDay: i.errorsLastDay ?? null,
    chainHead: i.chainHead?.toString() ?? null,
    indexedTo: i.indexedTo?.toString() ?? null,
    blocksBehind,
  };
}

/// Runs the probes. Each one fails on its own, so a slow RPC still lets the
/// page show that the database is fine, and the other way round.
export async function probeHealth(now = new Date()): Promise<HealthReport> {
  const [{ db }, { publicClient }, { normalizePrivateKey }, { privateKeyToAccount }, { countRecentErrors }] = await Promise.all([
    import("./db"),
    import("./chainClient"),
    import("./keys"),
    import("viem/accounts"),
    import("./log"),
  ]);
  const key = normalizePrivateKey(process.env.RELAYER_PRIVATE_KEY);
  const relayer = key ? privateKeyToAccount(key).address : null;
  const timeout = <T>(p: Promise<T>, ms = 4_000) =>
    Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

  const [state, head, lastSale, balance, errors] = await Promise.allSettled([
    timeout(db.indexerState.findUnique({ where: { key: "lastBlock" } })),
    timeout(publicClient.getBlockNumber()),
    timeout(db.payment.findFirst({ orderBy: { timestamp: "desc" }, select: { timestamp: true } })),
    relayer ? timeout(publicClient.getBalance({ address: relayer })) : Promise.resolve(null),
    timeout(countRecentErrors(now)),
  ]);

  const dbOk = state.status === "fulfilled" && lastSale.status === "fulfilled";
  const stateRow = state.status === "fulfilled" ? state.value : null;
  return assessHealth({
    dbOk,
    indexedTo: stateRow ? BigInt(stateRow.lastBlock) : null,
    chainHead: head.status === "fulfilled" ? head.value : null,
    relayer,
    relayerBalanceWei: balance.status === "fulfilled" ? balance.value : null,
    lastSaleAt: lastSale.status === "fulfilled" ? lastSale.value?.timestamp ?? null : null,
    lowBalanceWei: lowBalanceWei(),
    errorsLastDay: errors.status === "fulfilled" ? errors.value : null,
    now,
  });
}
