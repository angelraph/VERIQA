import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, HttpRequestError, TimeoutError } from "viem";
import { merchantRegistryAbi, readUrls } from "@veriga/shared";

const SHOP = "0x00000000000000000000000000000000000000aa";
const BUYER = "0x00000000000000000000000000000000000000bb";
const s = vi.hoisted(() => {
  process.env.MERCHANT_REGISTRY_ADDRESS = "0x00000000000000000000000000000000000000Cc";
  return { saved: false, syncFinds: false, asked: null as any, logs: [] as any[] };
});
vi.mock("../src/db", () => ({ db: { payment: { findFirst: async (q: any) => ((s.asked = q.where), s.saved ? { txHash: "0xfirst" } : null) } } }));
vi.mock("../src/chainClient", () => ({ publicClient: { getBlockNumber: async () => 1_000n, getLogs: async () => s.logs } }));
vi.mock("../src/sync", async (real) => ({ ...((await real()) as object), syncNow: async () => void (s.saved ||= s.syncFinds) }));
vi.mock("../src/poller", () => ({ pollOnce: async () => undefined }));
vi.mock("../src/prismaRepository", () => ({ PrismaRepository: class {} }));

import { later } from "../src/background";
import { recentlyOpened, recordedSale } from "../src/relayer/again";
import { isNetworkHiccup } from "../src/sync";

const sale = { merchant: SHOP.toLowerCase(), customer: BUYER, amount: "05000000", saleRef: `0x${"AB".repeat(32)}` };

describe("a phone that lost the answer and sends the same thing again", () => {
  beforeEach(() => Object.assign(s, { saved: false, syncFinds: false, logs: [] }));

  it("gets the first sale back, and only for the same shop, customer, amount and code", async () => {
    s.saved = true;
    expect(await recordedSale(sale)).toBe("0xfirst");
    expect(s.asked).toMatchObject({ merchantWallet: expect.stringMatching(/^0x0+Aa$/i), amount: "5000000", invoiceRef: `0x${"ab".repeat(32)}` });
    expect(s.asked.payer.toLowerCase()).toBe(BUYER);
  });
  it("looks on QIE when the first sale isn't saved yet", async () => {
    s.syncFinds = true;
    expect(await recordedSale(sale)).toBe("0xfirst");
  });
  it("is still refused when somebody else used the code", async () => {
    expect(await recordedSale(sale)).toBeNull();
  });
  it("gets the shop it just opened back, and nobody else's", async () => {
    const topics = encodeEventTopics({ abi: merchantRegistryAbi as any, eventName: "MerchantRegistered", args: { wallet: SHOP } as any });
    const inputs = (merchantRegistryAbi as unknown as any[]).find((x) => x.type === "event" && x.name === "MerchantRegistered").inputs.filter((i: any) => !i.indexed);
    const data = encodeAbiParameters(inputs, inputs.map((i: any) => (i.type === "string" ? "x" : i.type === "bool" ? false : 1n)));
    s.logs = [{ topics, data, address: SHOP, transactionHash: "0xopened", blockNumber: 999n, logIndex: 0 }];
    expect(await recentlyOpened(SHOP)).toBe("0xopened");
    expect(await recentlyOpened(BUYER)).toBeNull();
  });
});

describe("QIE being slow", () => {
  it("is not counted as a fault, but a real fault is", () => {
    expect(isNetworkHiccup(new TimeoutError({ body: {}, url: "http://x" }))).toBe(true);
    expect(isNetworkHiccup(new HttpRequestError({ url: "http://x", status: 502 }))).toBe(true);
    expect(isNetworkHiccup(new Error("column does not exist"))).toBe(false);
  });
  it("moves to another QIE server, but never away from a test network", () => {
    const all = readUrls();
    expect(all.length).toBe(5);
    expect(new Set(readUrls("https://rpc3mainnet.qie.digital"))).toHaveProperty("size", 5);
    expect(readUrls("https://rpc3mainnet.qie.digital")[0]).toContain("rpc3");
    expect(readUrls("http://127.0.0.1:8545")).toEqual(["http://127.0.0.1:8545"]);
  });
});

describe("work after the answer", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("is handed to Vercel, or waited for when that isn't possible", () => {
    const handed: unknown[] = [];
    expect(later({ waitUntil: (p: unknown) => handed.push(p) } as never, Promise.reject(new Error("x")))).toBe(true);
    expect(handed.length).toBe(1);
    vi.stubEnv("VERCEL", "1");
    expect(later({} as never, Promise.resolve())).toBe(false);
  });
});
