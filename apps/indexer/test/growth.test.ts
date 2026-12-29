import { describe, expect, it } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { ACTION_TYPES, actionDomain } from "@veriga/shared";
import { verifyAction } from "../src/growth/auth";
import { computeToday, localDayStart, visitState, weeklyLeaders } from "../src/growth/compute";
import { decodeProfileURI, referrerOf } from "../src/growth/profile";

const CHAIN = 1990;

async function sign(action: string, payload: unknown, issuedAt = Math.floor(Date.now() / 1000), key = generatePrivateKey()) {
  const acct = privateKeyToAccount(key);
  const body = { signer: acct.address, action, payload: JSON.stringify(payload), issuedAt };
  const signature = await acct.signTypedData({
    domain: actionDomain(CHAIN),
    types: ACTION_TYPES,
    primaryType: "VerigaAction",
    message: { action, payload: body.payload, issuedAt: BigInt(issuedAt) },
  });
  return { ...body, signature, address: acct.address };
}

describe("signed app actions", () => {
  it("accepts a fresh signature from the claimed signer", async () => {
    const b = await sign("reward.set", { everyN: 5, text: "10% off" });
    const v = await verifyAction(b, "reward.set", undefined, CHAIN);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.signer).toBe(b.address);
      expect(v.payload).toEqual({ everyN: 5, text: "10% off" });
    }
  });

  it("rejects the wrong action, an old signature, and a forged signer", async () => {
    const b = await sign("debt.create", { id: "x" });
    expect((await verifyAction(b, "debt.settle", undefined, CHAIN)).ok).toBe(false);
    const old = await sign("reward.set", {}, Math.floor(Date.now() / 1000) - 3600);
    expect((await verifyAction(old, "reward.set", undefined, CHAIN)).ok).toBe(false);
    const other = privateKeyToAccount(generatePrivateKey()).address;
    expect((await verifyAction({ ...b, signer: other }, "debt.create", undefined, CHAIN)).ok).toBe(false);
    const tampered = { ...b, payload: JSON.stringify({ id: "y" }) };
    expect((await verifyAction(tampered, "debt.create", undefined, CHAIN)).ok).toBe(false);
  });
});

describe("today summary", () => {
  const units = (usd: number) => String(Math.round(usd * 1e6));
  // 9 Dec 2026, 15:00 in Lagos (UTC+1, getTimezoneOffset = -60)
  const now = new Date("2026-12-09T14:00:00Z");

  it("splits today and yesterday by the phone's own midnight", () => {
    expect(new Date(localDayStart(now, -60)).toISOString()).toBe("2026-12-08T23:00:00.000Z");
    const sales = [
      { payer: "0xa", amount: units(5), timestamp: new Date("2026-12-08T23:30:00Z") }, // 00:30 Lagos today
      { payer: "0xb", amount: units(2.5), timestamp: new Date("2026-12-09T09:10:00Z") },
      { payer: "0xb", amount: units(1), timestamp: new Date("2026-12-09T09:40:00Z") },
      { payer: "0xa", amount: units(4), timestamp: new Date("2026-12-08T22:30:00Z") }, // 23:30 Lagos yesterday
    ];
    const t = computeToday(sales, -60, now);
    expect(t.today).toEqual({ sales: 3, volumeUSD: 8.5, customers: 2, newCustomers: 1, bestHour: 10 });
    expect(t.yesterday).toEqual({ sales: 1, volumeUSD: 4 });
    expect(t.week).toHaveLength(7);
    expect(t.week[6]).toEqual({ date: "2026-12-09", sales: 3, volumeUSD: 8.5 });
  });

  it("handles a quiet day", () => {
    const t = computeToday([], -60, now);
    expect(t.today.sales).toBe(0);
    expect(t.today.bestHour).toBeNull();
  });
});

describe("loyalty visits", () => {
  it("unlocks on every Nth visit and counts down otherwise", () => {
    const reward = { everyN: 5, text: "10% off" };
    expect(visitState(3, reward)).toMatchObject({ visits: 3, unlocked: false, toNext: 2 });
    expect(visitState(5, reward)).toMatchObject({ unlocked: true, toNext: 5 });
    expect(visitState(10, reward).unlocked).toBe(true);
    expect(visitState(4, null)).toEqual({ visits: 4, reward: null, unlocked: false, toNext: null });
  });
});

describe("shops of the week", () => {
  it("ranks by distinct organic customers and ignores team and shop wallets", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    const recent = new Date("2026-12-08T12:00:00Z");
    const old = new Date("2026-11-20T12:00:00Z");
    const p = (m: string, c: string, t = recent) => ({ merchantWallet: m, payer: c, timestamp: t });
    const leaders = weeklyLeaders(
      [p("0xS1", "0xc1"), p("0xS1", "0xc1"), p("0xS2", "0xc1"), p("0xS2", "0xc2"), p("0xS2", "0xS1"), p("0xS3", "0xc9", old), p("0xT", "0xc3"), p("0xS1", "0xteam")],
      ["0xS1", "0xS2", "0xS3", "0xT"].map((wallet) => ({ wallet, createdAt: old })),
      new Set(["0xt", "0xteam"]),
      now
    );
    expect(leaders).toEqual([
      { wallet: "0xS2", customers: 2, sales: 2 },
      { wallet: "0xS1", customers: 1, sales: 2 },
    ]);
  });
});

describe("profile referral", () => {
  const enc = (o: object) => `data:application/json;base64,${Buffer.from(JSON.stringify(o)).toString("base64")}`;
  it("reads the referring shop from the on-chain profile", () => {
    const ref = "0x1111111111111111111111111111111111111111";
    expect(referrerOf(enc({ name: "Ada", ref }))).toBe(ref);
    expect(referrerOf(enc({ name: "Ada", ref: "nope" }))).toBeNull();
    expect(referrerOf(enc({ name: "Ada" }))).toBeNull();
    expect(decodeProfileURI("ipfs://abc").name).toBe("abc");
  });
});
