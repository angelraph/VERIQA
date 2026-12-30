import { describe, it, expect, beforeEach, vi } from "vitest";

const s = vi.hoisted(() => {
  process.env.MERCHANT_REGISTRY_ADDRESS = "0x00000000000000000000000000000000000000Cc";
  return { inDb: false, onQie: false as boolean | "no answer", syncFinds: false, syncs: 0 };
});
vi.mock("../src/db", () => ({ db: { merchant: { findUnique: async () => (s.inDb ? { wallet: "x" } : null) } } }));
vi.mock("../src/chainClient", () => ({
  publicClient: {
    readContract: async () => {
      if (s.onQie === "no answer") throw new Error("timeout");
      return s.onQie;
    },
  },
}));
vi.mock("../src/sync", () => ({
  syncNow: async () => {
    s.syncs++;
    s.inDb ||= s.syncFinds;
  },
}));

import { needShop, shopState } from "../src/growth/shop";

const ask = async () => {
  let status = 200;
  const res = { status: (n: number) => ((status = n), res), json: () => res };
  const ok = await needShop(res as never, "0x1", "only a registered shop can save a sale");
  return { ok, status };
};

describe("a shop that opened seconds ago", () => {
  beforeEach(() => Object.assign(s, { inDb: false, onQie: false, syncFinds: false, syncs: 0 }));

  it("is read from QIE at once, so its first sale is saved", async () => {
    Object.assign(s, { onQie: true, syncFinds: true });
    expect(await ask()).toEqual({ ok: true, status: 200 });
    expect(s.syncs).toBe(1);
  });
  it("is asked to try again when it can't be read yet, so the phone keeps the sale", async () => {
    s.onQie = true;
    expect(await shopState("0x1", 10)).toBe("new");
    s.onQie = "no answer";
    expect(await ask()).toEqual({ ok: false, status: 503 });
  });
  it("still refuses someone who has no shop, and asks QIE nothing about a known one", async () => {
    expect(await ask()).toEqual({ ok: false, status: 403 });
    expect(s.syncs).toBe(0);
    s.inDb = true;
    expect(await ask()).toEqual({ ok: true, status: 200 });
  });
});
