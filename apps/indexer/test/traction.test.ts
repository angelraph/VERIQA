import { describe, it, expect } from "vitest";
import { computeTraction, type TractionPayment } from "../src/routes/traction";

const NOW = new Date("2026-11-23T12:00:00Z");
let nextReceiptId = 0;
const p = (merchant: string, payer: string, usd: number, tier = 0, daysAgo = 0): TractionPayment => ({
  receiptId: String(nextReceiptId++),
  merchantWallet: merchant,
  payer,
  amount: String(usd * 1e6),
  tier,
  method: tier === 0 ? 0 : 2,
  timestamp: new Date(NOW.getTime() - daysAgo * 86_400_000),
  repaidToPool: "0",
  txHash: `0xtx${nextReceiptId}`,
});

describe("computeTraction", () => {
  const merchants = [
    { wallet: "0xM1", createdAt: NOW },
    { wallet: "0xM2", createdAt: NOW },
    { wallet: "0xTEAMSHOP", createdAt: NOW },
  ];

  it("excludes team wallets, self-payments and merchant-to-merchant payments", () => {
    const t = computeTraction(
      [
        p("0xM1", "0xC1", 10),
        p("0xM1", "0xC1", 5, 1),
        p("0xM1", "0xC2", 20, 0, 10),
        p("0xM1", "0xM1", 999), // self
        p("0xM1", "0xM2", 999), // merchant paying merchant
        p("0xM2", "0xTEAM", 999), // team payer
        p("0xTEAMSHOP", "0xC3", 999), // team merchant
      ],
      merchants,
      new Set(["0xteam", "0xteamshop"]),
      NOW
    );
    expect(t.organic.receipts).toBe(3);
    expect(t.organic.distinctCustomers).toBe(2);
    expect(t.organic.repeatCustomers).toBe(1);
    expect(t.organic.settledVolumeUSD).toBe(30);
    expect(t.organic.attestedVolumeUSD).toBe(5);
    expect(t.organic.merchantsRegistered).toBe(2);
    expect(t.organic.activeMerchants7d).toBe(1);
    expect(t.excluded.receipts).toBe(4);
  });

  it("keeps what a customer bought before opening their own shop", () => {
    const shops = [...merchants, { wallet: "0xC1", createdAt: new Date(NOW.getTime() - 86_400_000) }];
    const t = computeTraction([p("0xM1", "0xC1", 10, 1, 3), p("0xM1", "0xC1", 7, 1, 0)], shops, new Set(), NOW);
    expect(t.organic.receipts).toBe(1); // the first sale; the later one is shop to shop
    expect(t.organic.attestedVolumeUSD).toBe(10);
    expect(t.organic.distinctCustomers).toBe(1);
    expect(t.excluded.receipts).toBe(1);
  });

  it("builds a 30-day daily series ending today", () => {
    const t = computeTraction([p("0xM1", "0xC1", 10)], merchants, new Set(), NOW);
    expect(t.daily).toHaveLength(30);
    expect(t.daily.at(-1)).toEqual({ date: "2026-11-23", receipts: 1, customers: 1, volumeUSD: 10 });
  });

  it("counts distinct signer wallets, not relayer-sent transactions", () => {
    // A relayer submits attested sales on the merchant's behalf, so an explorer
    // sees one sender for all of them. The two parties who actually signed each
    // sale are still two distinct wallets, and that's what this counts.
    const t = computeTraction(
      [
        p("0xM1", "0xC1", 10, 1),
        p("0xM1", "0xC2", 5, 1, 1),
        p("0xM2", "0xC1", 20, 0, 2), // 0xC1 reused: still one wallet
      ],
      merchants,
      new Set(),
      NOW
    );
    expect(t.signers.distinctWallets).toBe(4); // 0xM1, 0xM2, 0xC1, 0xC2
    expect(t.signers.events).toHaveLength(3);
    // most recent first
    expect(t.signers.events[0]).toMatchObject({ merchantWallet: "0xM1", payer: "0xC1", tier: "attested", amountUSD: 10 });
    expect(t.signers.events[0].txHash).toBeTruthy();
    expect(t.signers.events.at(-1)).toMatchObject({ merchantWallet: "0xM2", payer: "0xC1", tier: "settled", amountUSD: 20 });
  });

  it("excludes team-wallet and self-payment signers from the distinct count", () => {
    const t = computeTraction(
      [p("0xM1", "0xC1", 10, 1), p("0xTEAMSHOP", "0xC3", 999)],
      merchants,
      new Set(["0xteamshop"]),
      NOW
    );
    expect(t.signers.distinctWallets).toBe(2); // 0xM1, 0xC1 only
  });
});
