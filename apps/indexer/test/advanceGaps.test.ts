import { describe, expect, it } from "vitest";
import { firstAdvanceGaps } from "@veriga/shared";

// Live pool terms on QIE mainnet: score 50, lend 50% of crypto sales, $1 first
// limit, 2 distinct crypto-paying customers a month.
const live = { minScore: 50n, advanceBps: 5_000n, minPayers: 2n, creditLimit: 1_000_000n, poolIdle: 1_518_000n };

describe("what stands between a shop and its first advance", () => {
  it("a shop with one $1.40 crypto sale needs one more customer and $0.60 more", () => {
    const g = firstAdvanceGaps({ ...live, score: 99n, payers: 1n, volume: 1_400_000n });
    expect(g.scoreOk).toBe(true);
    expect(g.payersLeft).toBe(1n);
    expect(g.volumeNeeded).toBe(2_000_000n);
    expect(g.volumeLeft).toBe(600_000n);
    expect(g.ready).toBe(false);
  });

  it("two customers paying $2 between them unlock the full $1", () => {
    const g = firstAdvanceGaps({ ...live, score: 99n, payers: 2n, volume: 2_000_000n });
    expect(g.ready).toBe(true);
    expect(g.wouldBorrow).toBe(1_000_000n);
    expect(g.volumeLeft).toBe(0n);
  });

  it("smaller volume still unlocks a smaller advance, matching maxAdvanceFor", () => {
    const g = firstAdvanceGaps({ ...live, score: 99n, payers: 2n, volume: 1_500_000n });
    expect(g.ready).toBe(true);
    expect(g.wouldBorrow).toBe(750_000n);
    expect(g.volumeLeft).toBe(500_000n);
  });

  it("a low score or an empty pool blocks it", () => {
    expect(firstAdvanceGaps({ ...live, score: 49n, payers: 2n, volume: 2_000_000n }).ready).toBe(false);
    const empty = firstAdvanceGaps({ ...live, poolIdle: 0n, score: 99n, payers: 2n, volume: 2_000_000n });
    expect(empty.poolOk).toBe(false);
    expect(empty.ready).toBe(false);
  });

  it("the pool's idle money caps the advance", () => {
    const g = firstAdvanceGaps({ ...live, poolIdle: 400_000n, score: 99n, payers: 3n, volume: 5_000_000n });
    expect(g.wouldBorrow).toBe(400_000n);
  });

  it("rounds the volume needed up so the shop is never told too little", () => {
    const g = firstAdvanceGaps({ ...live, advanceBps: 3_000n, score: 99n, payers: 2n, volume: 0n });
    expect(g.volumeNeeded).toBe(3_333_334n);
  });
});
