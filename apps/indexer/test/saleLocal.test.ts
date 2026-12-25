import { describe, expect, it } from "vitest";
import { checkDebtAmount, checkLocalAmount, localLabel } from "../src/growth/saleLocal";
import { computeToday } from "../src/growth/compute";

const rates = { USD: 1, NGN: 1400, GHS: 12 };
const units = (usd: number) => BigInt(Math.round(usd * 1e6));

describe("typed local amounts", () => {
  it("keeps the exact amount the shop typed", () => {
    expect(checkLocalAmount({ currency: "NGN", amount: 100_000 }, units(100_000 / 1400), rates)).toEqual({ currency: "NGN", amount: 100_000 });
  });

  it("allows a slightly older rate but not a different amount", () => {
    expect(checkLocalAmount({ currency: "NGN", amount: 100_000 }, units(100_000 / 1370), rates)).not.toBeNull();
    expect(checkLocalAmount({ currency: "NGN", amount: 100 }, units(100_000 / 1400), rates)).toBeNull();
    expect(checkLocalAmount({ currency: "NGN", amount: 200_000 }, units(100_000 / 1400), rates)).toBeNull();
  });

  it("ignores dollars, unknown currencies and junk", () => {
    for (const raw of [undefined, null, "NGN", {}, { currency: "USD", amount: 5 }, { currency: "XXX", amount: 5 }, { currency: "toString", amount: 5 }, { currency: "NGN", amount: "7000" }, { currency: "NGN", amount: NaN }, { currency: "NGN", amount: -7000 }]) {
      expect(checkLocalAmount(raw, units(5), rates)).toBeNull();
    }
  });

  it("keeps a debt in the currency it was written in, dollars too", () => {
    expect(checkDebtAmount({ currency: "NGN", amount: 10_000 }, units(10_000 / 1400), rates)).toEqual({ currency: "NGN", amount: 10_000 });
    expect(checkDebtAmount({ currency: "USD", amount: 10 }, units(10), {})).toEqual({ currency: "USD", amount: 10 });
    expect(checkDebtAmount({ currency: "USD", amount: 12 }, units(10), rates)).toBeNull();
    expect(checkDebtAmount(undefined, units(10), rates)).toBeNull();
  });

  it("writes alerts the way shops write prices", () => {
    expect(localLabel({ currency: "NGN", amount: 3500 })).toBe("₦3,500");
    expect(localLabel({ currency: "NGN", amount: 250.5 })).toBe("₦250.50");
  });

  it("totals today's typed amounts per currency, with the dollars they cover", () => {
    const now = new Date("2026-12-09T14:00:00Z");
    const at = new Date("2026-12-09T10:00:00Z");
    const t = computeToday(
      [
        { payer: "0xa", amount: "2500000", timestamp: at, local: { currency: "NGN", amount: 3500 } },
        { payer: "0xb", amount: "1000000", timestamp: at, local: { currency: "NGN", amount: 1400 } },
        { payer: "0xc", amount: "4000000", timestamp: at },
        { payer: "0xa", amount: "9000000", timestamp: new Date("2026-12-07T10:00:00Z"), local: { currency: "NGN", amount: 12600 } },
      ],
      -60,
      now
    );
    expect(t.today.volumeUSD).toBe(7.5);
    expect(t.today.typed).toEqual({ NGN: { amount: 4900, usd: 3.5 } });
  });
});
