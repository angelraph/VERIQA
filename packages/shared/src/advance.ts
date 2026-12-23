/// What still stands between a shop and its first advance, worked out from the
/// same numbers WorkingCapitalPool.maxAdvanceFor checks on-chain. The pool lends
/// `advanceBps` of the shop's crypto-paid sales this month, capped by its credit
/// limit and by the money the pool has idle. So the smallest useful advance
/// (the full credit limit) needs creditLimit * BPS / advanceBps of crypto sales.
export type AdvanceInputs = {
  score: bigint;
  minScore: bigint;
  payers: bigint;
  minPayers: bigint;
  volume: bigint; // QUSDC units (6 decimals), crypto-paid sales counted this month
  advanceBps: bigint;
  creditLimit: bigint; // QUSDC units
  poolIdle: bigint; // QUSDC units
};

export type AdvanceGaps = {
  scoreOk: boolean;
  payersLeft: bigint;
  volumeNeeded: bigint; // crypto sales needed to borrow the full credit limit
  volumeLeft: bigint;
  poolOk: boolean;
  /// What the shop could borrow if it met every condition today.
  wouldBorrow: bigint;
  ready: boolean;
};

const BPS = 10_000n;

export function firstAdvanceGaps(i: AdvanceInputs): AdvanceGaps {
  const scoreOk = i.score >= i.minScore;
  const payersLeft = i.payers >= i.minPayers ? 0n : i.minPayers - i.payers;
  const volumeNeeded = i.advanceBps === 0n ? 0n : (i.creditLimit * BPS + i.advanceBps - 1n) / i.advanceBps;
  const volumeLeft = i.volume >= volumeNeeded ? 0n : volumeNeeded - i.volume;
  let wouldBorrow = (i.volume * i.advanceBps) / BPS;
  if (wouldBorrow > i.creditLimit) wouldBorrow = i.creditLimit;
  if (wouldBorrow > i.poolIdle) wouldBorrow = i.poolIdle;
  const poolOk = i.poolIdle > 0n;
  return {
    scoreOk,
    payersLeft,
    volumeNeeded,
    volumeLeft,
    poolOk,
    wouldBorrow,
    ready: scoreOk && payersLeft === 0n && poolOk && wouldBorrow > 0n,
  };
}
