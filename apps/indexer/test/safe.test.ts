import { createHash } from "node:crypto";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ACTION_TYPES, actionDomain, activeChain } from "@veriga/shared";

const s = vi.hoisted(() => ({ safes: new Map<string, any>(), payments: [] as any[], quick: [] as any[] }));
const pageOf = (all: any[], q: any) => all.filter((r) => r.merchantWallet === q.where.merchantWallet).slice(q.skip ?? 0, (q.skip ?? 0) + (q.take ?? all.length));
vi.mock("../src/db", () => ({
  db: {
    shopSafe: {
      findUnique: async (q: any) => s.safes.get(q.where.wallet) ?? null,
      upsert: async (q: any) => void s.safes.set(q.where.wallet, { ...(s.safes.get(q.where.wallet) ?? q.create), ...q.update }),
      updateMany: async (q: any) => void (s.safes.has(q.where.wallet) && Object.assign(s.safes.get(q.where.wallet), q.data)),
    },
    payment: { findMany: async (q: any) => (q.where.invoiceRef ? s.payments.filter((p) => q.where.invoiceRef.in.includes(p.invoiceRef)) : pageOf(s.payments, q)) },
    quickSale: { findMany: async (q: any) => pageOf(s.quick, q) },
    saleSeller: { findMany: async () => [] },
    saleLocal: { findMany: async () => [] },
    rateHit: { count: async () => 0, create: async () => ({}), deleteMany: async () => ({}) },
  },
}));
vi.mock("../src/growth/shop", () => ({ needShop: async () => true, shopState: async () => "shop" }));

import { safeRouter } from "../src/routes/safe";

const app = express().use(express.json({ limit: "512kb" })).use(safeRouter);
const acct = privateKeyToAccount(generatePrivateKey());
const thief = privateKeyToAccount(generatePrivateKey());
const backup = `vb1.600000.${"a".repeat(22)}.${"b".repeat(16)}.${"c".repeat(110)}`;
const lock = "ab".repeat(32);
let ip = 0;

async function signed(action: string, payload: unknown, by = acct) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const text = JSON.stringify(payload);
  const signature = await by.signTypedData({ domain: actionDomain(activeChain.id), types: ACTION_TYPES, primaryType: "VerigaAction", message: { action, payload: text, issuedAt: BigInt(issuedAt) } });
  return { signer: by.address, action, payload: text, issuedAt, signature };
}
const open = (body: object, from = `10.0.0.${++ip}`) => request(app).post("/open").set("x-forwarded-for", from).send(body);

beforeEach(() => {
  s.safes.clear();
  s.payments = [];
  s.quick = [];
});

describe("a shop key kept with Veriga", () => {
  it("comes back only for the right passcode, and the lock itself is never stored", async () => {
    expect((await request(app).post("/save").send(await signed("safe.save", { backup, lock }))).status).toBe(200);
    expect(JSON.stringify([...s.safes.values()])).not.toContain(lock);
    expect((await open({ shop: acct.address, lock })).body.backup).toBe(backup);
    const wrong = await open({ shop: acct.address, lock: "cd".repeat(32) });
    const none = await open({ shop: thief.address, lock });
    expect([wrong.status, wrong.body]).toEqual([403, { error: "no match" }]);
    expect([none.status, none.body]).toEqual([wrong.status, wrong.body]);
  });

  it("refuses an unlocked key and anything else that isn't a sealed backup", async () => {
    for (const bad of [`0x${"1".repeat(64)}`, "vb1.x", { a: 1 }]) expect((await request(app).post("/save").send(await signed("safe.save", { backup: bad, lock }))).status).toBe(400);
    expect(s.safes.size).toBe(0);
  });

  it("stops someone guessing", async () => {
    await request(app).post("/save").send(await signed("safe.save", { backup, lock }));
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await open({ shop: acct.address, lock: "ef".repeat(32) }, "9.9.9.9")).status);
    expect(codes.slice(0, 10).every((c) => c === 403)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });

  it("is gone once the owner removes it, and can't be opened with an empty lock", async () => {
    await request(app).post("/save").send(await signed("safe.save", { backup, lock }));
    await request(app).post("/remove").send(await signed("safe.remove", {}));
    expect((await open({ shop: acct.address, lock })).status).toBe(403);
    expect((await open({ shop: acct.address, lock: "" })).status).toBe(400);
  });

  it("can't be replaced by someone else", async () => {
    await request(app).post("/save").send(await signed("safe.save", { backup, lock }));
    const forged = { ...(await signed("safe.save", { backup, lock: "cd".repeat(32) }, thief)), signer: acct.address };
    expect((await request(app).post("/save").send(forged)).status).toBe(401);
    expect((await open({ shop: acct.address, lock })).status).toBe(200);
  });
});

describe("customer names", () => {
  const data = `vn1.${"a".repeat(16)}.${"b".repeat(50_000)}`;
  const hash = createHash("sha256").update(data).digest("hex");
  it("are kept for the shop that signed them, and only it can ask", async () => {
    expect((await request(app).post("/names").send({ ...(await signed("safe.names", { hash })), data })).status).toBe(200);
    expect((await request(app).post("/list").send(await signed("safe.list", {}))).body.names).toBe(data);
    expect((await request(app).post("/list").send(await signed("safe.list", {}, thief))).body.names).toBeNull();
    expect((await request(app).post("/names").send({ ...(await signed("safe.names", { hash })), data: `${data}x` })).status).toBe(400);
  });
});

describe("the full history", () => {
  const all = async (kind: string, by = acct) => {
    const rows: any[] = [];
    for (let page = 0; ; page++) {
      const r = await request(app).post("/history").send(await signed("history.list", { kind, page }, by));
      rows.push(...r.body.rows);
      if (!r.body.more) return rows;
    }
  };
  it("has every sale across pages, removed ones too, and counts a scanned one once", async () => {
    const at = new Date("2026-12-01T10:00:00Z");
    s.quick = Array.from({ length: 2_300 }, (_, i) => ({ id: i.toString(16).padStart(i === 7 ? 64 : 32, "0"), merchantWallet: acct.address, amount: "5000000", localCurrency: "NGN", localAmount: 7000, seller: "Bola", createdAt: at, cancelledAt: i === 3 ? at : null, confirmedAt: null, ledgerTx: "0xabc", proof: "{}" }));
    s.payments = [{ receiptId: "1", merchantWallet: acct.address, payer: thief.address, amount: "5000000", invoiceRef: `0x${(7).toString(16).padStart(64, "0")}`, timestamp: at, txHash: "0xdef", tier: 1 }];
    const saved = await all("saved");
    const confirmed = await all("confirmed");
    expect(saved.length + confirmed.length).toBe(2_300);
    expect(new Set([...saved, ...confirmed].map((r) => r.ref)).size).toBe(2_300);
    expect(saved.filter((r) => r.status === "removed")).toHaveLength(1);
    expect(saved[0]).toMatchObject({ amountUSD: 5, local: { currency: "NGN", amount: 7000 }, seller: "Bola", record: "{}", txHash: "0xabc" });
    expect(confirmed[0].status).toBe("confirmed");
    expect(await all("saved", thief)).toHaveLength(0);
  });
});
