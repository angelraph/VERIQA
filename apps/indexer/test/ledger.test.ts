import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { salesLedgerAbi } from "@veriga/shared";
import type { PrismaClient } from "@prisma/client";

// The queue that puts sales on QIE, against a small stand-in for the contract.
const file = path.resolve(__dirname, "../prisma/test-ledger.db");
const url = `file:${file.replace(/\\/g, "/")}`;
// Read once, when the shared package loads.
const LEDGER = vi.hoisted(() => (process.env.SALES_LEDGER_ADDRESS = "0x00000000000000000000000000000000000000aA"));
const shop = privateKeyToAccount(generatePrivateKey()).address;
const buyer = privateKeyToAccount(generatePrivateKey()).address;

const chain = vi.hoisted(() => ({ calls: [] as { functionName: string; args: any[] }[], receipts: new Map<string, unknown>(), sealed: new Map<string, string>(), confirmed: 0, fail: null as string | null, balance: 10n ** 18n }));
vi.mock("../src/chainClient", () => ({
  requireAddress: (n: string) => n,
  publicClient: {
    getBalance: async () => chain.balance,
    simulateContract: async (c: { functionName: string; args: any[] }) => {
      if (chain.fail === c.functionName) throw new Error("refused");
      return { result: c.functionName === "sealSales" ? BigInt(c.args[0].filter((s: any) => !chain.sealed.has(s.saleRef)).length) : 0n };
    },
    waitForTransactionReceipt: async ({ hash }: { hash: string }) => chain.receipts.get(hash),
  },
}));

let db: PrismaClient;
let ledger: typeof import("../src/ledger");

const log = (eventName: string, args: Record<string, unknown>, tx: Hex, n: number) => {
  const inputs = (salesLedgerAbi as readonly any[]).find((x) => x.type === "event" && x.name === eventName).inputs as { name: string; type: string; indexed: boolean }[];
  const rest = inputs.filter((i) => !i.indexed);
  return { address: LEDGER, topics: encodeEventTopics({ abi: salesLedgerAbi, eventName, args } as never), data: encodeAbiParameters(rest as never, rest.map((i) => args[i.name]) as never), transactionHash: tx, blockNumber: 9n, logIndex: n };
};

beforeAll(async () => {
  for (const f of [file, `${file}-journal`]) if (fs.existsSync(f)) fs.rmSync(f);
  process.env.DATABASE_URL = url;
  process.env.RELAYER_PRIVATE_KEY = generatePrivateKey();
  execSync("npx prisma db push --schema prisma/schema.sqlite.prisma --skip-generate --accept-data-loss", { cwd: path.resolve(__dirname, ".."), env: { ...process.env, DATABASE_URL: url }, stdio: "ignore" });
  const client = await import("../src/relayer/client");
  vi.spyOn(client, "relayerClient").mockReturnValue({
    account: { address: "0x00000000000000000000000000000000000000bB" },
    writeContract: async ({ functionName, args }: { functionName: string; args: any[] }) => {
      chain.calls.push({ functionName, args });
      const tx = `0x${String(chain.calls.length).padStart(64, "0")}` as Hex;
      const logs: unknown[] = [];
      if (functionName === "sealSales")
        for (const s of args[0]) {
          if (chain.sealed.has(s.saleRef)) continue;
          chain.sealed.set(s.saleRef, s.seal);
          logs.push(log("SaleSealed", s, tx, logs.length));
        }
      if (functionName === "markRemoved" && chain.sealed.has(args[1])) logs.push(log("SaleRemoved", { merchant: args[0], saleRef: args[1], seal: args[2] }, tx, 0));
      if (functionName === "recordConfirmedSale") logs.push(log("SaleConfirmed", { saleId: BigInt(chain.confirmed++), merchant: args[0], customer: args[1], amount: args[2], saleRef: args[3], timestamp: 1_800_000_000n, seal: args[6] }, tx, 0));
      chain.receipts.set(tx, { status: "success", logs, transactionHash: tx });
      return tx;
    },
  } as never);
  ledger = await import("../src/ledger");
  ({ db } = await import("../src/db"));
});
afterAll(async () => {
  await db.$disconnect();
  for (const f of [file, `${file}-journal`]) if (fs.existsSync(f)) fs.rmSync(f);
});
beforeEach(async () => {
  await Promise.all([db.quickSale.deleteMany({}), db.pendingSale.deleteMany({}), db.saleSeller.deleteMany({}), db.payment.deleteMany({})]);
  await db.merchant.upsert({ where: { wallet: shop }, update: {}, create: { wallet: shop, profileURI: "", createdAt: new Date(), registeredAtBlock: "1" } });
  chain.calls.length = 0;
  chain.sealed.clear();
  chain.fail = null;
  chain.balance = 10n ** 18n;
});

const sale = (n: number, extra: object = {}) => db.quickSale.create({ data: { id: String(n).padStart(32, "a"), merchantWallet: shop, amount: "7654321987", proof: `{"n":${n}}`, ...extra } });
const REF = `0x${"c4".repeat(32)}` as Hex;
const confirmedSale = async (extra: object = {}, amount = "90000000000") => {
  await db.saleSeller.create({ data: { id: `${shop}:${REF}`.toLowerCase(), merchantWallet: shop, saleRef: REF, seller: "Bola", memberWallet: buyer, amount: "90000000000", proof: '{"offer":1}' } });
  await db.pendingSale.create({ data: { saleRef: REF, merchant: shop, customer: buyer, amount, deadline: "1900000000", customerSig: "0x12", ledger: true, ...extra } });
  await db.quickSale.create({ data: { id: REF.slice(2), merchantWallet: shop, amount, confirmedAt: new Date() } });
};

describe("every sale goes on QIE", () => {
  it("sends saved sales together, and never the amount", async () => {
    for (let i = 0; i < 120; i++) await sale(i);
    expect(await ledger.flushLedger()).toEqual({ ran: true, waiting: 0 });
    expect(chain.calls.map((c) => c.args[0].length)).toEqual([50, 50, 20]);
    expect(await db.quickSale.count({ where: { ledgerTx: null } })).toBe(0);
    const sent = JSON.stringify(chain.calls, (_, v) => (typeof v === "bigint" ? v.toString() : v));
    expect(sent).not.toContain("7654321987");
    expect(chain.sealed.get(ledger.ledgerRef(String(7).padStart(32, "a")))).toBe(ledger.sealOf('{"n":7}'));
    await ledger.flushLedger();
    expect(chain.calls).toHaveLength(3);
    // Sent before, but the answer never arrived: nothing is paid twice.
    await db.quickSale.updateMany({ data: { ledgerTx: null, ledgerTried: null } });
    await ledger.flushLedger();
    expect(chain.calls).toHaveLength(3);
  }, 20_000);

  it("gives an older sale a secret record first, so its amount can't be guessed", async () => {
    const q = await sale(1, { proof: null });
    await ledger.flushLedger();
    const { proof } = await db.quickSale.findUniqueOrThrow({ where: { id: q.id } });
    expect(JSON.parse(proof!).secret).toMatch(/^[0-9a-f]{64}$/);
    expect(chain.sealed.get(ledger.ledgerRef(q.id))).toBe(ledger.sealOf(proof!));
  });

  it("marks a removal, and never sends a sale that was removed first", async () => {
    const a = await sale(1);
    await sale(2, { cancelledAt: new Date() });
    await ledger.flushLedger();
    expect(chain.sealed.size).toBe(1);
    await db.quickSale.update({ where: { id: a.id }, data: { cancelledAt: new Date(), ledgerTried: null, removedProof: "gone" } });
    await ledger.flushLedger();
    expect(chain.calls.at(-1)).toMatchObject({ functionName: "markRemoved", args: [shop, ledger.ledgerRef(a.id), ledger.sealOf("gone")] });
    expect((await db.quickSale.findUniqueOrThrow({ where: { id: a.id } })).removedTx).toBeTruthy();
  });

  it("records a big confirmed sale once, with its amount and receipt", async () => {
    await confirmedSale();
    await ledger.flushLedger();
    await ledger.flushLedger();
    expect(chain.calls).toHaveLength(1);
    expect(chain.calls[0].args).toEqual([shop, buyer, 90_000_000_000n, REF, 1_900_000_000n, "0x12", ledger.sealOf('{"offer":1}')]);
    expect(await db.payment.findMany()).toMatchObject([{ merchantWallet: shop, payer: buyer, amount: "90000000000", invoiceRef: REF, tier: 1, method: 2 }]);
    expect((await db.payment.findFirstOrThrow()).receiptId).toMatch(/^L\d+$/);
  });

  it("sends no confirmation the shop didn't write down, or for a sale it removed", async () => {
    await confirmedSale({}, "95000000000");
    await ledger.flushLedger();
    await db.pendingSale.updateMany({ data: { amount: "90000000000", ledgerTried: null } });
    await db.quickSale.updateMany({ data: { cancelledAt: new Date() } });
    await ledger.flushLedger();
    expect(chain.calls).toHaveLength(0);
  });

  it("does not record again what already has a receipt", async () => {
    await confirmedSale();
    await db.payment.create({ data: { receiptId: "5", merchantWallet: shop, payer: buyer, amount: "90000000000", invoiceRef: REF, timestamp: new Date(), txHash: "0xold", blockNumber: "1", tier: 1, method: 2 } });
    await ledger.flushLedger();
    expect(chain.calls).toHaveLength(0);
    expect((await db.pendingSale.findFirstOrThrow()).ledgerTx).toBe("0xold");
  });

  it("keeps going when one kind fails, and tries it again later", async () => {
    await confirmedSale();
    await sale(1);
    chain.fail = "recordConfirmedSale";
    expect(await ledger.flushLedger()).toEqual({ ran: true, waiting: 0 });
    expect(chain.calls.map((c) => c.functionName)).toEqual(["sealSales"]);
    chain.fail = null;
    await db.pendingSale.updateMany({ data: { ledgerTried: new Date(Date.now() - 6 * 60_000) } });
    await ledger.flushLedger();
    expect(chain.calls.at(-1)!.functionName).toBe("recordConfirmedSale");
  });

  it("seals a confirmed sale whose confirmation never got through", async () => {
    await db.quickSale.create({ data: { id: REF.slice(2), merchantWallet: shop, amount: "5", proof: "x", confirmedAt: new Date(Date.now() - 3 * 86_400_000) } });
    await ledger.flushLedger();
    expect(chain.sealed.get(REF)).toBe(ledger.sealOf("x"));
  });

  it("waits, and loses nothing, when the fees run low or another server is sending", async () => {
    await sale(1);
    chain.balance = 1n;
    expect(await ledger.flushLedger()).toEqual({ ran: false, waiting: 1 });
    chain.balance = 10n ** 18n;
    const both = await Promise.all([ledger.flushLedger(), ledger.flushLedger()]);
    expect(both.some((r) => r.ran)).toBe(true);
    expect(chain.calls).toHaveLength(1);
  });

  it("counts a sale once when both contracts report it", async () => {
    const { PrismaRepository } = await import("../src/prismaRepository");
    const args = { merchant: shop, customer: buyer, amount: 5n, saleRef: REF, timestamp: 1_800_000_000n, seal: REF };
    await ledger.applyLedgerLog(new PrismaRepository(), { eventName: "SaleConfirmed", args: { ...args, saleId: 70n }, transactionHash: "0x1", blockNumber: 1n });
    await ledger.applyLedgerLog(new PrismaRepository(), { eventName: "SaleConfirmed", args: { ...args, saleId: 71n }, transactionHash: "0x2", blockNumber: 1n });
    expect(await db.payment.count()).toBe(1);
  });
});
