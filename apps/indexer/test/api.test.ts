import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import request from "supertest";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";

// Uses a dedicated, absolute-path SQLite file so this integration test never
// touches the real dev.db, and env is set (then modules dynamically imported)
// before any Prisma client is constructed against it.
const testDbPath = path.resolve(__dirname, "../prisma/test-api.db");
const testDbUrl = `file:${testDbPath.replace(/\\/g, "/")}`;

let app: Express;
let db: PrismaClient;

beforeAll(async () => {
  for (const f of [testDbPath, `${testDbPath}-journal`]) {
    if (fs.existsSync(f)) fs.rmSync(f);
  }

  process.env.DATABASE_URL = testDbUrl;
  // Keep the API test independent of any local .env (dotenv never overrides set vars).
  for (const k of ["RELAYER_PRIVATE_KEY", "UPDATER_PRIVATE_KEY", "TEAM_WALLETS", "MERCHANT_REGISTRY_ADDRESS"]) process.env[k] = "";
  execSync("npx prisma db push --schema prisma/schema.sqlite.prisma --skip-generate --accept-data-loss", {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, DATABASE_URL: testDbUrl },
    stdio: "ignore",
  });

  process.env.PAYMENT_RECEIPTS_ADDRESS ||= "0x4e1A43B27F83532d1547C64b353Cb23CDd7A490E";
  ({ app } = await import("../src/server"));
  ({ db } = await import("../src/db"));

  await db.merchant.create({
    data: {
      wallet: "0x1111111111111111111111111111111111111111",
      profileURI: "ipfs://merchant1",
      createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      registeredAtBlock: "100",
      passVerified: true,
      qieName: "mamatiti.qie",
    },
  });
  await db.payment.create({
    data: {
      receiptId: "0",
      merchantWallet: "0x1111111111111111111111111111111111111111",
      payer: "0x2222222222222222222222222222222222222222",
      amount: (50_000_000).toString(), // 50 QUSDC, 6 decimals
      invoiceRef: "0xref",
      timestamp: new Date(),
      txHash: "0xtx1",
      blockNumber: "101",
    },
  });
});

afterAll(async () => {
  await db.$disconnect();
  for (const f of [testDbPath, `${testDbPath}-journal`]) {
    if (fs.existsSync(f)) fs.rmSync(f);
  }
});

describe("GET /api/health", () => {
  it("returns ok", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});

describe("GET /api/merchants/:wallet", () => {
  it("returns the merchant profile with a live-computed trust score breakdown", async () => {
    const res = await request(app).get("/api/merchants/0x1111111111111111111111111111111111111111");
    expect(res.status).toBe(200);
    expect(res.body.wallet).toBe("0x1111111111111111111111111111111111111111");
    expect(res.body.passVerified).toBe(true);
    expect(res.body.trustScore).toBeGreaterThan(0);
    expect(res.body.scoreBreakdown.settledTxCount).toBe(1);
    expect(res.body.scoreBreakdown.settledVolumeUSD).toBe(50);
  });

  it("returns 404 for an unknown wallet", async () => {
    const res = await request(app).get("/api/merchants/0x3333333333333333333333333333333333333333");
    expect(res.status).toBe(404);
  });
});

describe("GET /api/merchants/:wallet/payments", () => {
  it("returns the payment history with amounts converted to USD", async () => {
    const res = await request(app).get("/api/merchants/0x1111111111111111111111111111111111111111/payments");
    expect(res.status).toBe(200);
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.payments[0].amountUSD).toBe(50);
    expect(res.body.payments[0].payer).toBe("0x2222222222222222222222222222222222222222");
  });
});

describe("GET /api/customers/:wallet/receipts", () => {
  it("returns the customer's portable receipts across merchants", async () => {
    const res = await request(app).get("/api/customers/0x2222222222222222222222222222222222222222/receipts");
    expect(res.status).toBe(200);
    expect(res.body.receipts).toHaveLength(1);
    expect(res.body.receipts[0].merchant).toBe("0x1111111111111111111111111111111111111111");
    expect(res.body.receipts[0].merchantPassVerified).toBe(true);
    expect(res.body.receipts[0].amountUSD).toBe(50);
  });

  it("returns an empty list for a wallet with no receipts", async () => {
    const res = await request(app).get("/api/customers/0x4444444444444444444444444444444444444444/receipts");
    expect(res.status).toBe(200);
    expect(res.body.receipts).toHaveLength(0);
  });
});

describe("GET /api/merchants", () => {
  it("lists all registered merchants", async () => {
    const res = await request(app).get("/api/merchants");
    expect(res.status).toBe(200);
    expect(res.body.merchants.some((m: { wallet: string }) => m.wallet === "0x1111111111111111111111111111111111111111")).toBe(true);
  });
});

describe("v2 endpoints", () => {
  it("resolves a merchant by .qie name, with or without the suffix", async () => {
    const a = await request(app).get("/api/merchants/mamatiti.qie");
    const b = await request(app).get("/api/merchants/MamaTiti");
    expect(a.status).toBe(200);
    expect(a.body.wallet).toBe("0x1111111111111111111111111111111111111111");
    expect(b.body.wallet).toBe("0x1111111111111111111111111111111111111111");
  });

  it("accepts a lowercase address", async () => {
    const res = await request(app).get("/api/merchants/0x1111111111111111111111111111111111111111");
    expect(res.status).toBe(200);
  });

  it("serves a score proof whose hash matches its canonical inputs", async () => {
    const { keccak256, toBytes } = await import("viem");
    const res = await request(app).get("/api/merchants/0x1111111111111111111111111111111111111111/score-proof");
    expect(res.status).toBe(200);
    expect(res.body.version).toBe("veriga-trust-v2");
    expect(keccak256(toBytes(res.body.canonical))).toBe(res.body.inputsHash);
  });

  it("exports CSV and ISO 20022 camt.053 statements", async () => {
    const csv = await request(app).get("/api/merchants/0x1111111111111111111111111111111111111111/statement.csv");
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.text.split(String.fromCharCode(13, 10))[1]).toContain("50.00");
    const xml = await request(app).get("/api/merchants/0x1111111111111111111111111111111111111111/statement.xml");
    expect(xml.status).toBe(200);
    expect(xml.text).toContain("camt.053.001.08");
    const bad = await request(app).get("/api/merchants/0x1111111111111111111111111111111111111111/statement.pdf");
    expect(bad.status).toBe(400);
  });

  it("reports organic traction", async () => {
    const res = await request(app).get("/api/traction");
    expect(res.status).toBe(200);
    expect(res.body.organic.receipts).toBe(1);
    expect(res.body.organic.distinctCustomers).toBe(1);
    expect(res.body.daily).toHaveLength(30);
  });

  it("reports the relayer as disabled when unconfigured", async () => {
    const res = await request(app).get("/api/relay/status");
    expect(res.body.enabled).toBe(false);
  });
});

describe("growth endpoints", () => {
  async function signed(key: `0x${string}`, action: string, payload: unknown) {
    const { privateKeyToAccount } = await import("viem/accounts");
    const { ACTION_TYPES, actionDomain, activeChain } = await import("@veriga/shared");
    const acct = privateKeyToAccount(key);
    const issuedAt = Math.floor(Date.now() / 1000);
    const body = { signer: acct.address, action, payload: JSON.stringify(payload), issuedAt };
    const signature = await acct.signTypedData({
      domain: actionDomain(activeChain.id),
      types: ACTION_TYPES,
      primaryType: "VerigaAction",
      message: { action, payload: body.payload, issuedAt: BigInt(issuedAt) },
    });
    return { ...body, signature };
  }

  let shopKey: `0x${string}`;
  let shop: `0x${string}`;
  const customerKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;

  beforeAll(async () => {
    const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");
    shopKey = generatePrivateKey();
    shop = privateKeyToAccount(shopKey).address;
    const ref = "0x1111111111111111111111111111111111111111";
    const profile = `data:application/json;base64,${Buffer.from(JSON.stringify({ name: "Ada Fabrics", ref })).toString("base64")}`;
    await db.merchant.create({ data: { wallet: shop, profileURI: profile, createdAt: new Date(), registeredAtBlock: "200" } });
  });

  it("credits the shop that brought a new shop in", async () => {
    const res = await request(app).get("/api/growth/referrals/0x1111111111111111111111111111111111111111");
    expect(res.status).toBe(200);
    expect(res.body.shops).toHaveLength(1);
    expect(res.body.shops[0]).toMatchObject({ wallet: shop, name: "Ada Fabrics", sales: 0 });
    const t = await request(app).get("/api/traction");
    expect(t.body.growth.referredShops).toBe(1);
  });

  it("lets only the shop set its loyalty reward, then counts visits against it", async () => {
    const { generatePrivateKey } = await import("viem/accounts");
    const stranger = await request(app).post("/api/growth/reward").send(await signed(generatePrivateKey(), "reward.set", { everyN: 2, text: "Free drink" }));
    expect(stranger.status).toBe(403);
    const ok = await request(app).post("/api/growth/reward").send(await signed(shopKey, "reward.set", { everyN: 2, text: "Free drink" }));
    expect(ok.status).toBe(200);
    expect(ok.body.reward).toEqual({ everyN: 2, text: "Free drink" });

    const { privateKeyToAccount } = await import("viem/accounts");
    const customer = privateKeyToAccount(customerKey).address;
    for (const id of ["g1", "g2"]) {
      await db.payment.create({
        data: { receiptId: id, merchantWallet: shop, payer: customer, amount: "1000000", invoiceRef: "0x", timestamp: new Date(), txHash: `0x${id}`, blockNumber: "201", tier: 1, method: 2 },
      });
    }
    const v = await request(app).get(`/api/growth/visits/${shop}/${customer}`);
    expect(v.body).toMatchObject({ visits: 2, unlocked: true, reward: { everyN: 2, text: "Free drink" } });
  });

  it("summarises today and ranks shops of the week", async () => {
    const today = await request(app).get(`/api/growth/today/${shop}?tz=0`);
    expect(today.status).toBe(200);
    expect(today.body.today.sales).toBe(2);
    expect(today.body.today.volumeUSD).toBe(2);
    expect(today.body.owed).toEqual({ count: 0, amountUSD: 0 });
    const lb = await request(app).get("/api/growth/leaderboard");
    expect(lb.body.leaders.map((l: { wallet: string }) => l.wallet)).toContain(shop);
  });

  it("records a debt, lets the customer confirm it on their phone, and the shop mark it paid", async () => {
    const id = "ab".repeat(16);
    const created = await request(app).post("/api/growth/debts").send(await signed(shopKey, "debt.create", { id, amount: "2500000", customerLabel: "Chidi", note: "2 yards" }));
    expect(created.status).toBe(200);
    expect(created.body.debt.amountUSD).toBe(2.5);

    const pub = await request(app).get(`/api/growth/debts/${id}`);
    expect(pub.body.shop).toBe("Ada Fabrics");
    expect(pub.body.debt.customerLabel).toBeUndefined();

    const selfConfirm = await request(app).post(`/api/growth/debts/${id}/confirm`).send(await signed(shopKey, "debt.confirm", { id }));
    expect(selfConfirm.status).toBe(400);
    const confirmed = await request(app).post(`/api/growth/debts/${id}/confirm`).send(await signed(customerKey, "debt.confirm", { id }));
    expect(confirmed.body.debt.confirmedAt).toBeTruthy();

    const owed = await request(app).get(`/api/growth/today/${shop}?tz=0`);
    expect(owed.body.owed).toEqual({ count: 1, amountUSD: 2.5 });

    const list = await request(app).post("/api/growth/debts/list").send(await signed(shopKey, "debt.list", {}));
    expect(list.body.debts[0].customerLabel).toBe("Chidi");

    const strangerSettle = await request(app).post(`/api/growth/debts/${id}/settle`).send(await signed(customerKey, "debt.settle", { id }));
    expect(strangerSettle.status).toBe(403);
    const settled = await request(app).post(`/api/growth/debts/${id}/settle`).send(await signed(shopKey, "debt.settle", { id }));
    expect(settled.body.debt.settledAt).toBeTruthy();
  });

  it("keeps a debt at the amount the shop typed, in naira or dollars", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ result: "success", rates: { USD: 1, NGN: 1400 } })));
    const rate = (await request(app).get("/api/fx")).body.rates.NGN as number;
    const naira = { currency: "NGN", amount: 10_000 };
    const dollars = { currency: "USD", amount: 10 };
    const create = async (id: string, usd: number, local: unknown) =>
      request(app).post("/api/growth/debts").send(await signed(shopKey, "debt.create", { id, amount: String(Math.round(usd * 1e6)), customerLabel: "Ngozi", local }));
    const [n, u, wrong] = ["c1", "c2", "c3"].map((x) => x.repeat(16));
    expect((await create(n, 10_000 / rate, naira)).body.debt.local).toEqual(naira);
    expect((await create(u, 10, dollars)).body.debt.local).toEqual(dollars);
    expect((await create(wrong, 10, { currency: "NGN", amount: 5 })).body.debt.local).toBeNull();
    vi.unstubAllGlobals();

    expect((await request(app).get(`/api/growth/debts/${n}`)).body.debt.local).toEqual(naira); // the customer sees the same
    const { owed } = (await request(app).get(`/api/growth/today/${shop}?tz=0`)).body;
    expect(owed.count).toBe(3);
    expect(owed.typed.NGN.amount).toBe(10_000);
    expect(owed.typed.USD.amount).toBe(10);
  });

  it("takes a debt in parts, never too much and never twice", async () => {
    const id = "d1".repeat(16);
    const act = async (key: `0x${string}`, what: string, payload: object) => request(app).post(`/api/growth/debts/${id}/${what}`).send(await signed(key, `debt.${what}`, { id, ...payload }));
    const pay = (payId: string, amount: unknown, key = shopKey) => act(key, "pay", { payId: payId.repeat(16), amount });
    const before = (await request(app).get(`/api/growth/today/${shop}?tz=0`)).body.owed;
    await request(app).post("/api/growth/debts").send(await signed(shopKey, "debt.create", { id, amount: "10000000", local: { currency: "USD", amount: 10 }, customerLabel: "Bola" }));

    expect((await pay("e1", 4, customerKey)).status).toBe(403); // the customer can't say they paid
    expect((await pay("e1", 10.01)).status).toBe(400);
    for (const junk of [0, -1, "4", null, 0.001]) expect((await pay("e1", junk)).status).toBe(400);
    expect((await pay("e1", 4)).body.debt).toMatchObject({ total: 10, paid: 4, balance: 6, balanceUSD: 6, settledAt: null });
    expect((await pay("e1", 4)).body.debt).toMatchObject({ paid: 4, balance: 6 }); // the same payment sent again

    const owed = (await request(app).get(`/api/growth/today/${shop}?tz=0`)).body.owed;
    expect(owed.count).toBe(before.count + 1);
    expect(owed.amountUSD).toBeCloseTo(before.amountUSD + 6, 2);

    // Two phones take the last $6 at the same moment: only one can win.
    const both = await Promise.all([pay("e2", 6), pay("e3", 6)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const done = (await request(app).get(`/api/growth/debts/${id}`)).body.debt;
    expect(done).toMatchObject({ paid: 10, balance: 0 });
    expect(done.settledAt).toBeTruthy();
    expect(done.payments.map((p: { amount: number }) => p.amount)).toEqual([4, 6]);
    expect((await pay("e4", 1)).status).toBe(409);
    expect((await act(shopKey, "cancel", {})).status).toBe(409); // paid debts stay paid
  });

  it("lets a shop cancel a mistake alone, but needs both sides once confirmed", async () => {
    const make = async (id: string) => request(app).post("/api/growth/debts").send(await signed(shopKey, "debt.create", { id, amount: "3000000", customerLabel: "Tola" }));
    const act = async (key: `0x${string}`, id: string, what: string) => request(app).post(`/api/growth/debts/${id}/${what}`).send(await signed(key, `debt.${what}`, { id }));
    const [mistake, agreed] = ["f1".repeat(16), "f2".repeat(16)];
    await make(mistake);
    expect((await act(customerKey, mistake, "cancel")).status).toBe(403); // a stranger until they confirm
    expect((await act(shopKey, mistake, "cancel")).body.debt).toMatchObject({ balance: 0, cancelAskedBy: null });
    expect((await act(customerKey, mistake, "confirm")).status).toBe(409);
    expect((await act(shopKey, mistake, "settle")).status).toBe(409);

    await make(agreed);
    await act(customerKey, agreed, "confirm");
    expect((await act(shopKey, agreed, "cancel")).body.debt).toMatchObject({ cancelAskedBy: "shop", cancelledAt: null, balance: 3 });
    expect((await act(shopKey, agreed, "cancel")).body.debt.cancelledAt).toBeNull(); // asking twice isn't agreement
    const ended = (await act(customerKey, agreed, "cancel")).body.debt;
    expect(ended.cancelledAt).toBeTruthy();
    expect(ended.balance).toBe(0);
    const list = await request(app).post("/api/growth/debts/list").send(await signed(shopKey, "debt.list", {}));
    expect(list.body.debts.map((d: { id: string }) => d.id)).toEqual(expect.arrayContaining([mistake, agreed])); // still in the history
  });

  describe("a sale saved without the customer", () => {
    const save = async (key: `0x${string}`, id: string, amount: string, local?: unknown) => request(app).post("/api/growth/quick").send(await signed(key, "quick.create", { id, amount, local }));
    const list = async (key: `0x${string}`) => (await request(app).post("/api/growth/quick/list").send(await signed(key, "quick.list", {}))).body.sales;
    const cancel = async (key: `0x${string}`, id: string) => request(app).post(`/api/growth/quick/${id}/cancel`).send(await signed(key, "quick.cancel", { id }));
    const id = "9a".repeat(16);

    it("is saved once, privately, and never counts as confirmed", async () => {
      const before = [await request(app).get("/api/traction"), await request(app).get(`/api/merchants/${shop}`), await request(app).get(`/api/growth/today/${shop}?tz=0`)].map((r) => JSON.stringify([r.body.organic, r.body.scoreBreakdown, r.body.today]));
      expect((await save(shopKey, id, "3500000", { currency: "USD", amount: 3.5 })).status).toBe(200);
      expect((await save(shopKey, id, "3500000")).status).toBe(200); // a retry
      const mine = await list(shopKey);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ id, amountUSD: 3.5, local: { currency: "USD", amount: 3.5 }, cancelledAt: null });
      expect(await list(customerKey)).toEqual([]);
      const after = [await request(app).get("/api/traction"), await request(app).get(`/api/merchants/${shop}`), await request(app).get(`/api/growth/today/${shop}?tz=0`)].map((r) => JSON.stringify([r.body.organic, r.body.scoreBreakdown, r.body.today]));
      expect(after).toEqual(before);
    });

    it("refuses strangers, bad amounts and another shop's id", async () => {
      expect((await save(customerKey, "9b".repeat(16), "1000000")).status).toBe(403);
      for (const amount of ["0", "-5", "100000000000001", "abc"]) expect((await save(shopKey, "9c".repeat(16), amount)).status).toBe(400);
      expect((await save(shopKey, "short", "1000000")).status).toBe(400);
      expect((await cancel(customerKey, id)).status).toBe(404);
      expect((await list(shopKey))[0].cancelledAt).toBeNull();
    });

    it("counts a sale once when the customer scans it after all, and names the cashier", async () => {
      const ref = "5c".repeat(32);
      const yesterday = Date.now() - 86_400_000;
      const create = async (rid: string, extra: object) => request(app).post("/api/growth/quick").send(await signed(shopKey, "quick.create", { id: rid, amount: "2000000", ...extra }));
      expect((await create(ref, { seller: "Amaka" })).status).toBe(200);
      const late = await create("9d".repeat(16), { seller: " Bola ", at: yesterday });
      expect(late.body.sale.seller).toBe("Bola");
      expect(new Date(late.body.sale.timestamp).getTime()).toBe(yesterday);
      expect(new Date((await create("9e".repeat(16), { at: Date.now() + 9e8 })).body.sale.timestamp).getTime()).toBeLessThanOrEqual(Date.now());
      expect((await list(shopKey)).map((s: { id: string }) => s.id)).toContain(ref);

      const name = async (key: `0x${string}`, saleRef: string) => request(app).post("/api/growth/quick/seller").send(await signed(key, "seller.set", { saleRef, seller: "Amaka" }));
      expect((await name(customerKey, `0x${ref}`)).status).toBe(403);
      expect((await name(shopKey, "nope")).status).toBe(400);
      expect((await name(shopKey, `0x${ref}`)).status).toBe(200);

      const { privateKeyToAccount } = await import("viem/accounts");
      await db.payment.create({
        data: { receiptId: "gq", merchantWallet: shop, payer: privateKeyToAccount(customerKey).address, amount: "2000000", invoiceRef: `0x${ref}`, timestamp: new Date(), txHash: "0xgq", blockNumber: "202", tier: 1, method: 2 },
      });
      const after = (await request(app).post("/api/growth/quick/list").send(await signed(shopKey, "quick.list", {}))).body;
      expect(after.sales.map((s: { id: string }) => s.id)).not.toContain(ref);
      expect(after.sellers[`0x${ref}`]).toBe("Amaka");
      await db.payment.delete({ where: { receiptId: "gq" } });
      await db.quickSale.deleteMany({ where: { id: { not: id } } });
    });

    it("keeps a removed sale in the list, marked", async () => {
      const first = await cancel(shopKey, id);
      expect(first.body.sale.cancelledAt).toBeTruthy();
      expect((await cancel(shopKey, id)).body.sale.cancelledAt).toBe(first.body.sale.cancelledAt);
      expect(await list(shopKey)).toHaveLength(1);
    });
  });

  describe("sales people on their own phones", () => {
    const post = async (path: string, key: `0x${string}`, action: string, payload: unknown) => request(app).post(`/api/growth/${path}`).send(await signed(key, action, payload));
    let bola: `0x${string}`, stranger: `0x${string}`, buyerKey: `0x${string}`, bolaWallet: string;
    const ref = `0x${"d7".repeat(32)}` as `0x${string}`;
    const sell = (key: `0x${string}`, id: string, extra: object = {}) => post("quick", key, "quick.create", { id, amount: "12000000000", forShop: shop, seller: "The Boss", ...extra });
    const mine = async (key: `0x${string}`) => post("team/sales", key, "sales.list", { forShop: shop });
    const confirm = async (saleRef: `0x${string}`, amount: bigint) => {
      const { privateKeyToAccount } = await import("viem/accounts");
      const { receiptsDomain, SALE_TYPES, contractAddresses, activeChain } = await import("@veriga/shared");
      const buyer = privateKeyToAccount(buyerKey);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 86_400);
      const customerSignature = await buyer.signTypedData({
        domain: receiptsDomain(activeChain.id, contractAddresses.paymentReceipts as `0x${string}`),
        types: { SaleConfirmation: SALE_TYPES.SaleConfirmation },
        primaryType: "SaleConfirmation",
        message: { merchant: shop as `0x${string}`, customer: buyer.address, amount, saleRef, deadline },
      });
      return request(app).post("/api/relay/pending").send({ merchant: shop, customer: buyer.address, amount: amount.toString(), saleRef, deadline: deadline.toString(), customerSignature });
    };

    beforeAll(async () => {
      const { privateKeyToAccount, generatePrivateKey } = await import("viem/accounts");
      [bola, stranger, buyerKey] = [generatePrivateKey(), generatePrivateKey(), generatePrivateKey()];
      bolaWallet = privateKeyToAccount(bola).address;
    });
    afterAll(async () => {
      await db.quickSale.deleteMany({ where: { memberWallet: { not: null } } });
      await db.saleSeller.deleteMany({ where: { memberWallet: { not: null } } });
      await db.pendingSale.deleteMany({ where: { merchant: shop } });
      await db.teamMember.deleteMany({});
    });

    it("can't sell until the owner approves, and only the owner can approve", async () => {
      expect((await post("team/join", bola, "team.join", { shop, name: "B" })).status).toBe(400);
      expect((await post("team/join", shopKey, "team.join", { shop, name: "Me" })).status).toBe(400);
      expect((await post("team/join", bola, "team.join", { shop: bolaWallet.replace(/.$/, "0"), name: "Bola" })).status).not.toBe(200);
      expect((await post("team/join", bola, "team.join", { shop, name: " Bola " })).body.state).toBe("waiting");
      expect((await sell(bola, "e1".repeat(16))).status).toBe(403);
      expect((await mine(bola)).status).toBe(403);
      expect((await post("team/offer", bola, "team.offer", { forShop: shop, saleRef: ref, amount: "5000000" })).status).toBe(403);
      for (const key of [bola, stranger]) expect((await post("team/set", key, "team.set", { member: bolaWallet, approve: true })).status).toBe(404);
      expect((await post("team/me", bola, "me.list", { shop })).body.state).toBe("waiting");

      const list = (await post("team/list", shopKey, "team.list", {})).body.members;
      expect(list).toMatchObject([{ wallet: bolaWallet, name: "Bola", state: "waiting" }]);
      expect((await post("team/list", stranger, "team.list", {})).body.members).toEqual([]);
      expect((await post("team/set", shopKey, "team.set", { member: bolaWallet, approve: true })).status).toBe(200);
      expect((await post("team/me", bola, "me.list", { shop })).body).toEqual({ state: "active", name: "Bola" });
    });

    it("records a big sale under the approved name, and shows each person only their own", async () => {
      const id = "e2".repeat(16);
      const saved = await sell(bola, id);
      expect(saved.status).toBe(200);
      expect(saved.body.sale).toMatchObject({ seller: "Bola", amountUSD: 12_000, customerConfirmed: false });
      await post("quick", shopKey, "quick.create", { id: "e3".repeat(16), amount: "1000000" });
      expect((await mine(bola)).body.sales.map((s: { id: string }) => s.id)).toEqual([id]);
      expect((await mine(stranger)).status).toBe(403);
      const owner = (await post("quick/list", shopKey, "quick.list", {})).body.sales;
      expect(owner.find((s: { id: string }) => s.id === id).seller).toBe("Bola");
      // Can't touch a sale that isn't theirs, or reuse its id.
      expect((await post(`quick/${"e3".repeat(16)}/cancel`, bola, "quick.cancel", { id: "e3".repeat(16), forShop: shop })).status).toBe(404);
      expect((await sell(bola, "e3".repeat(16))).status).toBe(409);
      expect((await post(`quick/${id}/cancel`, bola, "quick.cancel", { id, forShop: shop })).body.sale.cancelledAt).toBeTruthy();
      await db.quickSale.delete({ where: { id: "e3".repeat(16) } });
    });

    it("hands the owner's phone only sales that were written down first, for the same amount", async () => {
      const todo = async () => (await post("team/todo", shopKey, "todo.list", {})).body;
      expect((await post("team/offer", bola, "team.offer", { forShop: shop, saleRef: ref, amount: "100000000000001" })).body.error).toBe("AmountTooLarge");
      expect((await post("team/offer", bola, "team.offer", { forShop: shop, saleRef: ref, amount: "80000000" })).status).toBe(200);
      const other = `0x${"d8".repeat(32)}` as const;
      expect((await confirm(other, 80_000_000n)).status).toBe(200); // nobody on the team made this one
      expect(await todo()).toEqual({ team: 1, sales: [] });

      expect((await confirm(ref, 80_000_000n)).status).toBe(200);
      const { team, sales } = await todo();
      expect(team).toBe(1);
      expect(sales).toMatchObject([{ saleRef: ref, amount: "80000000" }]);
      const row = (await mine(bola)).body.sales.find((s: { id: string }) => s.id === ref.slice(2));
      expect(row).toMatchObject({ customerConfirmed: true, seller: "Bola", amountUSD: 80 });
      // Once the customer confirmed it, the sales person can't make it disappear.
      await post(`quick/${ref.slice(2)}/cancel`, bola, "quick.cancel", { id: ref.slice(2), forShop: shop });
      expect((await mine(bola)).body.sales.find((s: { id: string }) => s.id === ref.slice(2)).cancelledAt).toBeNull();

      await db.payment.create({ data: { receiptId: "tm", merchantWallet: shop, payer: bolaWallet, amount: "80000000", invoiceRef: ref, timestamp: new Date(), txHash: "0xtm", blockNumber: "203", tier: 1, method: 2 } });
      try {
        expect((await todo()).sales).toEqual([]);
        expect((await post("quick/list", shopKey, "quick.list", {})).body.sales.map((s: { id: string }) => s.id)).not.toContain(ref.slice(2));
      } finally {
        await db.payment.delete({ where: { receiptId: "tm" } });
      }
    });

    it("keeps a sale too big for QIE in the shop's record, confirmed by the customer", async () => {
      const list = async () => (await post("quick/list", shopKey, "quick.list", {})).body.sales as { id: string; amountUSD: number; customerConfirmed: boolean; seller: string | null }[];
      const [byBola, byOwner, loose] = ["d1", "d2", "d3"].map((x) => `0x${x.repeat(32)}` as `0x${string}`);
      expect((await confirm(loose, 40_000_000_000n)).body.error).toBe("AmountTooLarge"); // the shop never wrote it down
      expect((await post("team/offer", bola, "team.offer", { forShop: shop, saleRef: byBola, amount: "40000000000" })).status).toBe(200);
      expect((await confirm(byBola, 40_000_000_001n)).body.error).toBe("AmountTooLarge"); // nor for this amount
      expect((await post("team/offer", stranger, "team.offer", { forShop: shop, saleRef: byOwner, amount: "9000000000" })).status).toBe(403);
      expect((await post("team/offer", shopKey, "team.offer", { forShop: shop, saleRef: byOwner, amount: "9000000000" })).status).toBe(200);
      expect((await confirm(byBola, 40_000_000_000n)).status).toBe(200);
      expect((await confirm(byOwner, 9_000_000_000n)).status).toBe(200);
      const rows = await list();
      expect(rows.find((s) => s.id === byBola.slice(2))).toMatchObject({ amountUSD: 40_000, customerConfirmed: true, seller: "Bola" });
      expect(rows.find((s) => s.id === byOwner.slice(2))).toMatchObject({ amountUSD: 9_000, customerConfirmed: true, seller: null });
      // The owner's phone never tries to push these to QIE, which would refuse them.
      const todo = (await post("team/todo", shopKey, "todo.list", {})).body.sales.map((s: { saleRef: string }) => s.saleRef);
      expect(todo).not.toContain(byBola);
      expect(todo).not.toContain(byOwner);
    });

    it("gives a busy shop every sale, in pages, and the newest ones quickly", async () => {
      const at = Date.now() - 86_400_000;
      await db.quickSale.createMany({ data: Array.from({ length: 2300 }, (_, i) => ({ id: i.toString(16).padStart(32, "0"), merchantWallet: shop, memberWallet: bolaWallet, amount: "1000000", createdAt: new Date(at - i * 1000) })) });
      const ask = async (p: object) => (await post("quick/list", shopKey, "quick.list", p)).body;
      const seen = new Set<string>();
      let page = 0, more = true;
      while (more && page < 10) {
        const r = await ask({ page: page++ });
        for (const s of r.sales) seen.add(s.id);
        more = r.more;
      }
      expect(page).toBe(3);
      expect([...seen].filter((id) => id.startsWith("0000"))).toHaveLength(2300);
      const recent = await ask({ limit: 200 });
      expect(recent.sales.length).toBeGreaterThan(190);
      expect(recent.more).toBe(true);
      // Twenty people saving at the same moment: nothing lost, nothing doubled.
      const many = Array.from({ length: 40 }, (_, i) => `ee${i.toString(16).padStart(30, "0")}`);
      const saved = await Promise.all([...many, ...many].map((id) => sell(bola, id)));
      expect(saved.every((r) => r.status === 200)).toBe(true);
      expect(await db.quickSale.count({ where: { id: { startsWith: "ee0" } } })).toBe(40);
      await db.quickSale.deleteMany({ where: { OR: [{ id: { startsWith: "0000" } }, { id: { startsWith: "ee0" } }] } });
    });

    it("stops the moment the owner removes them, and asking again needs a new approval", async () => {
      expect((await post("team/set", shopKey, "team.set", { member: bolaWallet, approve: false })).status).toBe(200);
      expect((await sell(bola, "e4".repeat(16))).status).toBe(403);
      expect((await mine(bola)).status).toBe(403);
      expect((await post("team/me", bola, "me.list", { shop })).body.state).toBe("removed");
      expect((await post("team/set", shopKey, "team.set", { member: bolaWallet, approve: true })).status).toBe(404);
      expect((await post("team/join", bola, "team.join", { shop, name: "Bola" })).body.state).toBe("waiting");
      expect((await sell(bola, "e4".repeat(16))).status).toBe(403);
      // What they sold stays with the shop.
      expect((await post("quick/list", shopKey, "quick.list", {})).body.sales.some((s: { seller: string }) => s.seller === "Bola")).toBe(true);
    });
  });

  describe("bring a friend", () => {
    const keys = { ada: `0x${"a1".repeat(32)}`, ben: `0x${"b2".repeat(32)}`, cee: `0x${"c3".repeat(32)}` } as const;
    const wallet = async (k: `0x${string}`) => (await import("viem/accounts")).privateKeyToAccount(k).address;
    let n = 0;
    const buy = async (key: `0x${string}`, ref: string, minutesAgo: number) =>
      db.payment.create({ data: { receiptId: `friend${n++}`, merchantWallet: shop, payer: await wallet(key), amount: "1000000", invoiceRef: ref, timestamp: new Date(Date.now() - minutesAgo * 60_000), txHash: `0xf${n}`, blockNumber: "300", tier: 1, method: 2 } });
    const send = async (key: `0x${string}`, path: string, action: string, payload: object) => request(app).post(`/api/growth/friends${path}`).send(await signed(key, action, payload));
    const claim = async (key: `0x${string}`, from: `0x${string}`, saleRef: string) => send(key, "/claim", "friend.claim", { merchant: shop, from: await wallet(from), saleRef });

    it("counts a friend once, after a real first purchase, and the shop decides", async () => {
      await buy(keys.ada, "0xada1", 60);
      expect((await claim(keys.ben, keys.ada, "0xben1")).status).toBe(409); // no reward offered yet
      expect((await send(keys.ben, "", "friend.set", { text: "Free drink" })).status).toBe(403);
      expect((await send(shopKey, "", "friend.set", { text: "Free drink" })).body.text).toBe("Free drink");

      expect((await claim(keys.ben, keys.ada, "0xben1")).status).toBe(404); // nothing bought yet
      await buy(keys.ben, "0xBEN1", 30);
      expect((await claim(keys.ben, keys.ben, "0xben1")).status).toBe(400); // yourself
      expect((await claim(keys.ben, shopKey, "0xben1")).status).toBe(400); // the shop
      expect((await claim(keys.ben, keys.cee, "0xben1")).status).toBe(409); // not a customer
      const both = await Promise.all([claim(keys.ben, keys.ada, "0xben1"), claim(keys.ben, keys.ada, "0xben1")]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      expect((await claim(keys.ada, keys.ben, "0xada1")).status).toBe(409); // Ada was here before Ben
      await buy(keys.ben, "0xben2", 5);
      await buy(keys.cee, "0xcee1", 20);
      expect((await claim(keys.ben, keys.cee, "0xben2")).status).toBe(409); // already brought

      expect((await request(app).get(`/api/growth/friends/${shop}`)).body).toEqual({ text: "Free drink", toThank: 1 });
      expect((await send(keys.ben, "/list", "friends.list", {})).body.invites).toEqual([]);
      await send(shopKey, "", "friend.set", { text: "Something smaller" });
      const [one] = (await send(shopKey, "/list", "friends.list", {})).body.invites;
      expect(one).toMatchObject({ inviter: await wallet(keys.ada), friend: await wallet(keys.ben), text: "Free drink" }); // what was promised

      expect((await send(keys.ada, "/answer", "friend.answer", { id: one.id, give: true })).status).toBe(404);
      expect((await send(shopKey, "/answer", "friend.answer", { id: one.id, give: true })).status).toBe(200);
      expect((await send(shopKey, "/answer", "friend.answer", { id: one.id, give: true })).status).toBe(200); // a retry
      expect((await send(shopKey, "/answer", "friend.answer", { id: one.id, give: false })).status).toBe(409);
      expect((await request(app).get(`/api/growth/friends/${shop}`)).body.toThank).toBe(0);
      expect((await send(keys.ada, "/mine", "invites.list", {})).body.invites).toEqual([{ id: one.id, shop: "Ada Fabrics", text: "Free drink", given: true }]);
    });

    it("doesn't count someone who already buys there", async () => {
      const dee = `0x${"d4".repeat(32)}` as const;
      await buy(dee, "0xdee1", 10);
      await buy(dee, "0xdee2", 1);
      expect((await claim(dee, keys.ada, "0xdee2")).status).toBe(409);
    });
  });

  describe("a discount for paying on time", () => {
    const dollars = (n: number) => ({ amount: String(n * 1e6), local: { currency: "USD", amount: n } });
    const soon = () => new Date(Date.now() + 3 * 86_400_000).toISOString();
    const make = async (id: string, extra: object) => request(app).post("/api/growth/debts").send(await signed(shopKey, "debt.create", { id, customerLabel: "Bola", ...dollars(100), dueAt: soon(), rebate: 5, ...extra }));
    const pay = async (id: string, payId: string, amount: number) => request(app).post(`/api/growth/debts/${id}/pay`).send(await signed(shopKey, "debt.pay", { id, payId, amount }));

    it("takes it off once, only when everything else is paid in time", async () => {
      const id = "81".repeat(16);
      expect((await make(id, {})).body.debt).toMatchObject({ balance: 100, payNow: 95, rebate: { amount: 5, state: "open" } });
      expect((await pay(id, "82".repeat(16), 40)).body.debt).toMatchObject({ balance: 60, payNow: 55, settledAt: null, rebate: { state: "open" } });
      expect((await pay(id, "83".repeat(16), 60)).body.error).toContain("$55"); // never take more than is needed
      const done = (await pay(id, "84".repeat(16), 55)).body.debt;
      expect(done).toMatchObject({ total: 100, paid: 95, balance: 0, payNow: 0, rebate: { amount: 5, state: "given" } });
      expect(done.settledAt).toBeTruthy();
      expect((await pay(id, "84".repeat(16), 55)).body.debt.paid).toBe(95); // a retry changes nothing
      expect((await pay(id, "85".repeat(16), 1)).status).toBe(409);
    });

    it("gives nothing for a late payment", async () => {
      const id = "86".repeat(16);
      await make(id, {});
      await db.debt.update({ where: { id }, data: { dueAt: new Date(Date.now() - 1000) } });
      expect((await pay(id, "87".repeat(16), 95)).body.debt).toMatchObject({ balance: 5, payNow: 5, settledAt: null, rebate: { state: "missed" } });
      expect((await pay(id, "88".repeat(16), 5)).body.debt).toMatchObject({ paid: 100, balance: 0, rebate: { state: "missed" } });
    });

    it("needs a due date, a smaller amount than the debt, and a customer", async () => {
      expect((await make("91".repeat(16), { dueAt: undefined })).status).toBe(400);
      expect((await make("92".repeat(16), { dueAt: new Date(Date.now() - 86_400_000).toISOString() })).status).toBe(400);
      expect((await make("93".repeat(16), { rebate: 100 })).status).toBe(400);
      expect((await make("94".repeat(16), { rebate: -5 })).status).toBe(400);
      expect((await make("95".repeat(16), { direction: "supplier" })).status).toBe(400);
    });

    it("counts for older app versions that mark a debt paid", async () => {
      const id = "96".repeat(16);
      await make(id, {});
      const res = await request(app).post(`/api/growth/debts/${id}/settle`).send(await signed(shopKey, "debt.settle", { id }));
      expect(res.body.debt).toMatchObject({ paid: 95, balance: 0, rebate: { state: "given" } });
    });
  });

  describe("what the shop owes suppliers", () => {
    const supplierKey = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
    const act = async (key: `0x${string}`, id: string, what: string, payload: object = {}) => request(app).post(`/api/growth/debts/${id}/${what}`).send(await signed(key, `debt.${what}`, { id, ...payload }));
    const make = async (id: string, extra: object = {}) =>
      request(app).post("/api/growth/debts").send(await signed(shopKey, "debt.create", { id, direction: "supplier", amount: "100000000", local: { currency: "USD", amount: 100 }, customerLabel: "Emeka Wholesale", note: "10 cartons", ...extra }));
    const get = async (id: string) => (await request(app).get(`/api/growth/debts/${id}`)).body.debt;

    it("counts a payment only when the supplier confirms it", async () => {
      const id = "51".repeat(16);
      const before = (await request(app).get(`/api/growth/today/${shop}?tz=0`)).body.owed;
      const made = await make(id, { paidNow: 30, dueAt: new Date(Date.now() + 86_400_000).toISOString() });
      expect(made.body.debt).toMatchObject({ direction: "supplier", total: 100, paid: 0, waiting: 30, balance: 100 });
      expect(made.body.debt.dueAt).toBeTruthy();
      // It is money going out, so it never shows as owed to the shop, on Today or on older phones.
      expect((await request(app).get(`/api/growth/today/${shop}?tz=0`)).body.owed).toEqual(before);
      const old = await request(app).post("/api/growth/debts/list").send(await signed(shopKey, "debt.list", {}));
      expect(old.body.debts.some((d: { id: string }) => d.id === id)).toBe(false);
      const all = await request(app).post("/api/growth/debts/list").send(await signed(shopKey, "debt.list", { all: true }));
      expect(all.body.debts.some((d: { id: string }) => d.id === id)).toBe(true);

      expect((await act(shopKey, id, "confirm")).status).toBe(400);
      const yes = await act(supplierKey, id, "confirm", { payIds: [`first:${id}`] });
      expect(yes.body.debt).toMatchObject({ paid: 30, waiting: 0, balance: 70 });

      const payId = "52".repeat(16);
      expect((await act(shopKey, id, "pay", { payId, amount: 50 })).body.debt).toMatchObject({ balance: 70, waiting: 50 });
      expect((await act(shopKey, id, "pay", { payId: "53".repeat(16), amount: 21 })).status).toBe(400); // 20 left after what is waiting
      expect((await act(shopKey, id, "received", { payId })).status).toBe(403); // the shop can't confirm its own payment
      expect((await act(customerKey, id, "received", { payId })).status).toBe(403); // nor can a stranger
      expect((await act(customerKey, id, "refuse", { payId })).status).toBe(403);
      expect((await act(shopKey, id, "settle")).status).toBe(403);
      const both = await Promise.all([act(supplierKey, id, "received", { payId }), act(supplierKey, id, "received", { payId })]);
      expect(both.some((r) => r.status === 200)).toBe(true);
      expect(await get(id)).toMatchObject({ paid: 80, waiting: 0, balance: 20 }); // counted once
      expect((await act(supplierKey, id, "refuse", { payId })).status).toBe(409); // too late to take it back

      const last = await act(supplierKey, id, "pay", { payId: "54".repeat(16), amount: 20 }); // the supplier records it, so it counts at once
      expect(last.body.debt).toMatchObject({ paid: 100, balance: 0 });
      expect(last.body.debt.settledAt).toBeTruthy();
    });

    it("gives the full book in pages", async () => {
      const page = async (n: number) => (await request(app).post("/api/growth/debts/list").send(await signed(shopKey, "debt.list", { all: true, page: n }))).body;
      const first = await page(0);
      expect(first.debts.length).toBeGreaterThan(0);
      expect(first.more).toBe(false);
      expect((await page(1)).debts).toEqual([]);
    });

    it("shows a phone only the records it confirmed, from every shop", async () => {
      const mine = async (key: `0x${string}`) => request(app).post("/api/growth/debts/mine").send(await signed(key, "mine.list", {}));
      const seen = (await mine(supplierKey)).body.debts as { debt: { id: string; customerLabel?: string }; shop: string }[];
      const one = seen.find((x) => x.debt.id === "51".repeat(16));
      expect(one?.shop).toBe("Ada Fabrics");
      expect(one?.debt.customerLabel).toBeUndefined();
      expect((await mine(shopKey)).body.debts).toEqual([]);
      const forged = { ...(await signed(shopKey, "mine.list", {})), signer: (await signed(supplierKey, "mine.list", {})).signer };
      expect((await request(app).post("/api/growth/debts/mine").send(forged)).status).toBe(401);
    });

    it("lets a supplier say no to a payment or a record", async () => {
      const id = "61".repeat(16);
      await make(id, { paidNow: 40 });
      expect((await act(shopKey, id, "dispute")).status).toBe(400);
      expect((await act(supplierKey, id, "dispute")).body.debt.disputedAt).toBeTruthy();
      // Confirming without having seen the payment doesn't count the payment.
      expect((await act(supplierKey, id, "confirm")).body.debt).toMatchObject({ paid: 0, waiting: 40, disputedAt: null });
      expect((await act(supplierKey, id, "dispute")).status).toBe(409);
      expect((await act(supplierKey, id, "refuse", { payId: `first:${id}` })).body.debt).toMatchObject({ paid: 0, waiting: 0, balance: 100 });
      expect((await act(supplierKey, id, "received", { payId: `first:${id}` })).status).toBe(409);
    });

    it("takes big amounts both ways, and refuses nonsense", async () => {
      const big = { amount: "100000000000000", local: undefined };
      expect((await make("71".repeat(16), big)).status).toBe(200);
      expect((await make("72".repeat(16), { ...big, amount: "100000000000001" })).status).toBe(400);
      expect((await make("73".repeat(16), { ...big, direction: "customer" })).status).toBe(200);
      expect((await make("74".repeat(16), { direction: "bank" })).status).toBe(400);
      expect((await make("75".repeat(16), { paidNow: 101 })).status).toBe(400);
      expect((await make("76".repeat(16), { dueAt: "someday" })).status).toBe(400);
    });
  });

  it("reads debts from before part payments the same way", async () => {
    const base = { merchantWallet: shop, customerLabel: "Old", merchantSig: "0x", amount: "7164840" };
    await db.debt.create({ data: { ...base, id: "a7".repeat(16), settledAt: new Date() } });
    await db.debt.create({ data: { ...base, id: "a8".repeat(16) } });
    const get = async (id: string) => (await request(app).get(`/api/growth/debts/${id.repeat(16)}`)).body.debt;
    expect(await get("a7")).toMatchObject({ currency: "USD", total: 7.16, paid: 7.16, balance: 0 });
    expect(await get("a8")).toMatchObject({ currency: "USD", total: 7.16, paid: 0, balance: 7.16 });
    const settled = await request(app).post(`/api/growth/debts/${"a8".repeat(16)}/settle`).send(await signed(shopKey, "debt.settle", { id: "a8".repeat(16) }));
    expect(settled.body.debt).toMatchObject({ balance: 0, paid: 7.16 });
  });

  it("keeps a history of actions without anything private in it", async () => {
    const rows = await db.actionLog.findMany({ where: { ref: "ab".repeat(16) }, orderBy: { id: "asc" } });
    expect(rows.map((r) => [r.action, r.ok])).toEqual([
      ["debt.create", true],
      ["debt.confirm", false], // the shop tried to confirm its own debt
      ["debt.confirm", true],
      ["debt.settle", false], // a stranger tried to settle it
      ["debt.settle", true],
    ]);
    const all = JSON.stringify(await db.actionLog.findMany());
    for (const secret of ["Chidi", "2 yards", "2500000"]) expect(all).not.toContain(secret);
  });

  it("answers with an error and logs it when the database fails, and survives a broken log", async () => {
    const before = await db.errorLog.count();
    const spy = vi.spyOn(db.debt, "findUnique").mockRejectedValueOnce(new Error("connection lost") as never);
    const res = await request(app).get(`/api/growth/debts/${"ab".repeat(16)}`).timeout(5000);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body.error).not.toContain("connection lost");
    expect(await db.errorLog.count()).toBe(before + 1);

    const broken = vi.spyOn(db.actionLog, "create").mockRejectedValue(new Error("log down") as never);
    const ok = await request(app).post("/api/growth/reward").send(await signed(shopKey, "reward.set", { everyN: 2, text: "Free drink" }));
    broken.mockRestore();
    expect(ok.status).toBe(200);
  });

  it("takes error reports from phones, cleaned and limited", async () => {
    const send = () => request(app).post("/api/log/error").send({ message: 'Error: bad "Chidi"', path: "/d#" + "ab".repeat(16) });
    for (let i = 0; i < 12; i++) expect((await send()).status).toBe(204);
    const rows = await db.errorLog.findMany({ where: { source: "web" } });
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ message: "Error: bad [text]", path: "/d" });
  });

  it("keeps sale alerts off until push keys are configured", async () => {
    const res = await request(app).get("/api/growth/push/key");
    expect(res.body.enabled).toBe(false);
  });
});

describe("cash sales a wallet shop approves", () => {
  it("keeps a verified customer confirmation for the shop and rejects forgeries", async () => {
    const { privateKeyToAccount, generatePrivateKey } = await import("viem/accounts");
    const { receiptsDomain, SALE_TYPES, contractAddresses, activeChain } = await import("@veriga/shared");
    const customer = privateKeyToAccount(generatePrivateKey());
    const merchant = "0x1111111111111111111111111111111111111111" as const;
    const saleRef = `0x${"ab".repeat(32)}` as const;
    const amount = 14_660_000n;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
    const customerSignature = await customer.signTypedData({
      domain: receiptsDomain(activeChain.id, contractAddresses.paymentReceipts as `0x${string}`),
      types: { SaleConfirmation: SALE_TYPES.SaleConfirmation },
      primaryType: "SaleConfirmation",
      message: { merchant, customer: customer.address, amount, saleRef, deadline },
    });
    const body = { merchant, customer: customer.address, amount: amount.toString(), saleRef, deadline: deadline.toString(), customerSignature };

    expect((await request(app).get(`/api/relay/pending/${saleRef}`)).status).toBe(404);
    const forged = await request(app).post("/api/relay/pending").send({ ...body, amount: "99000000" });
    expect(forged.status).toBe(400);
    expect(forged.body.error).toBe("InvalidCustomerSignature");

    expect((await request(app).post("/api/relay/pending").send(body)).status).toBe(200);
    expect((await request(app).post("/api/relay/pending").send(body)).status).toBe(200); // a retry is fine
    const got = await request(app).get(`/api/relay/pending/${saleRef}`);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ customer: customer.address, amount: amount.toString(), customerSignature });

    const late = await request(app).post("/api/relay/pending").send({ ...body, deadline: "1" });
    expect(late.body.error).toBe("SignatureExpired");
  });

  it("keeps the price the shop typed and shows it with the sale", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ result: "success", rates: { USD: 1, NGN: 1400 } })));
    const { saveLocalAmount } = await import("../src/growth/saleLocal");
    const rate = (await request(app).get("/api/fx")).body.rates.NGN as number;
    const merchant = "0x1111111111111111111111111111111111111111";
    const payer = "0x5555555555555555555555555555555555555555";
    const saleRef = `0x${"cd".repeat(32)}`;
    const units = BigInt(Math.round((100_000 / rate) * 1e6));
    const typed = { currency: "NGN", amount: 100_000 };

    expect(await saveLocalAmount(merchant, saleRef, units, { currency: "NGN", amount: 5 })).toBeNull();
    expect(await saveLocalAmount(merchant, saleRef, units, typed)).toEqual(typed);
    expect(await saveLocalAmount(merchant, saleRef, units, typed)).toEqual(typed); // a retry is fine
    vi.unstubAllGlobals();

    await db.payment.create({
      data: { receiptId: "77", merchantWallet: merchant, payer, amount: units.toString(), invoiceRef: saleRef, timestamp: new Date(), txHash: "0xtx77", blockNumber: "177", tier: 1, method: 2 },
    });
    try {
      const sales = (await request(app).get(`/api/merchants/${merchant}/payments`)).body.payments;
      expect(sales.find((p: { receiptId: string }) => p.receiptId === "77").local).toEqual(typed);
      expect(sales.find((p: { receiptId: string }) => p.receiptId === "0").local).toBeNull();
      expect((await request(app).get("/api/receipts/77")).body.local).toEqual(typed);
      expect((await request(app).get(`/api/customers/${payer}/receipts`)).body.receipts[0].local).toEqual(typed);
      expect((await request(app).get(`/api/growth/today/${merchant}`)).body.today.typed.NGN.amount).toBe(100_000);
    } finally {
      await db.payment.delete({ where: { receiptId: "77" } });
    }
  });
});
