import { describe, it, expect } from "vitest";
import { parseEther } from "viem";
import { assessHealth, lowBalanceWei, SYNC_WARN_BLOCKS, SYNC_DOWN_BLOCKS, type HealthInputs } from "../src/health";

const NOW = new Date("2026-12-09T12:00:00Z");
const RELAYER = "0x2222222222222222222222222222222222222222";

const base = (over: Partial<HealthInputs> = {}): HealthInputs => ({
  dbOk: true,
  indexedTo: 1_000n,
  chainHead: 1_010n,
  relayer: RELAYER,
  relayerBalanceWei: parseEther("1"),
  lastSaleAt: new Date(NOW.getTime() - 90 * 60_000),
  lowBalanceWei: parseEther("0.05"),
  now: NOW,
  ...over,
});

describe("assessHealth", () => {
  it("reports every field when all is well", () => {
    const r = assessHealth(base());
    expect(r.ok).toBe(true);
    expect(r.checkedAt).toBe(NOW.toISOString());
    expect(r.db).toEqual({ ok: true, level: "ok" });
    expect(r.sync).toEqual({ level: "ok", indexedTo: "1000", chainHead: "1010", blocksBehind: 10 });
    expect(r.relayer).toEqual({ level: "ok", enabled: true, address: RELAYER, balanceQIE: "1", lowThresholdQIE: "0.05" });
    expect(r.lastSale).toEqual({ at: new Date(NOW.getTime() - 90 * 60_000).toISOString(), minutesAgo: 90 });
    // Older top-level fields stay for existing callers.
    expect(r.blocksBehind).toBe(10);
    expect(r.indexedTo).toBe("1000");
    expect(r.chainHead).toBe("1010");
  });

  it("grades sync lag", () => {
    expect(assessHealth(base({ indexedTo: 1_000n, chainHead: 1_000n + BigInt(SYNC_WARN_BLOCKS) })).sync.level).toBe("warn");
    const stalled = assessHealth(base({ indexedTo: 1_000n, chainHead: 1_000n + BigInt(SYNC_DOWN_BLOCKS) }));
    expect(stalled.sync.level).toBe("down");
    expect(stalled.ok).toBe(false);
    expect(assessHealth(base({ chainHead: null })).sync).toMatchObject({ level: "down", blocksBehind: null });
    // A head read from a lagging RPC node never shows negative lag.
    expect(assessHealth(base({ indexedTo: 1_020n })).sync.blocksBehind).toBe(0);
  });

  it("grades the relayer gas balance against the low threshold", () => {
    expect(assessHealth(base({ relayerBalanceWei: parseEther("0.02") })).relayer.level).toBe("warn");
    const empty = assessHealth(base({ relayerBalanceWei: parseEther("0.001") }));
    expect(empty.relayer.level).toBe("down");
    expect(empty.ok).toBe(false);
    expect(assessHealth(base({ relayerBalanceWei: null })).relayer).toMatchObject({ level: "warn", balanceQIE: null });
    expect(assessHealth(base({ relayer: null, relayerBalanceWei: null })).relayer).toMatchObject({ level: "down", enabled: false, address: null });
  });

  it("marks the database down and handles no sales yet", () => {
    const r = assessHealth(base({ dbOk: false, indexedTo: null, lastSaleAt: null }));
    expect(r.db).toEqual({ ok: false, level: "down" });
    expect(r.lastSale).toEqual({ at: null, minutesAgo: null });
    expect(r.ok).toBe(false);
  });
});

describe("lowBalanceWei", () => {
  it("reads the env threshold and falls back on junk", () => {
    expect(lowBalanceWei("0.5")).toBe(parseEther("0.5"));
    expect(lowBalanceWei(undefined)).toBe(parseEther("0.05"));
    expect(lowBalanceWei("lots")).toBe(parseEther("0.05"));
    expect(lowBalanceWei("0")).toBe(parseEther("0.05"));
  });
});
