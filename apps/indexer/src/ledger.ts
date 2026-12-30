import { randomBytes } from "node:crypto";
import type { PendingSale, QuickSale } from "@prisma/client";
import { getAddress, keccak256, parseEventLogs, toBytes, type Hex, type Log } from "viem";
import { contractAddresses, salesLedgerAbi } from "@veriga/shared";
import { publicClient } from "./chainClient";
import { db } from "./db";
import { handlePaymentRecorded } from "./eventHandlers";
import type { SignedAction } from "./growth/auth";
import { lowBalanceWei } from "./health";
import { logError } from "./log";
import { PrismaRepository } from "./prismaRepository";
import { relayerClient, sendInTurn } from "./relayer/client";
import type { Repository } from "./repository";
import { acquireLease, releaseLease } from "./sync";

/// Puts every cash and transfer sale on QIE, in the SalesLedger contract:
///  - a sale the shop saved by itself, as a seal that hides the amount
///  - a sale the customer confirmed for a sales person, or one above the limit of
///    the older receipts contract, with its amount and the customer's signature
///
/// Saving a sale never waits for this. Sales queue in the database and go out
/// together, so a busy shop costs little, and one that fails is tried again.
const LEASE = "ledgerLease";
const LEASE_MS = 100_000;
const BATCH = 50;
const RETRY_MS = 5 * 60_000;
/// Veriga pays for each sale, so one shop can't use it all up in a day.
const SHOP_DAILY = 5_000;
const repo = new PrismaRepository();

export const ledgerOn = () => Boolean(contractAddresses.salesLedger && relayerClient());

/// A sale id is 32 or 64 characters. On QIE every reference has 64.
export const ledgerRef = (id: string) => `0x${id.padEnd(64, "0")}` as Hex;
export const idsOfRef = (ref: string) => {
  const full = ref.slice(2).toLowerCase();
  return full.endsWith("0".repeat(32)) ? [full, full.slice(0, 32)] : [full];
};

/// The record behind a seal: exactly what the phone signed, and its signature.
/// The signature can't be guessed, so nobody can find the amount by trying some.
export const signedRecord = (shop: string, b: SignedAction) =>
  JSON.stringify({ v: 1, shop, signer: getAddress(b.signer), action: b.action, payload: b.payload, issuedAt: Number(b.issuedAt), signature: b.signature });
export const sealOf = (record: string) => keccak256(toBytes(record));

/// Sales saved before Veriga kept the signature. A random secret hides the amount.
const plainRecord = (q: QuickSale, what: "sale" | "removal") =>
  JSON.stringify({ v: 0, what, shop: q.merchantWallet, id: q.id, amount: q.amount, currency: q.localCurrency, typed: q.localAmount, seller: q.seller, at: q.createdAt.toISOString(), secret: randomBytes(32).toString("hex") });

async function send(functionName: "sealSales" | "markRemoved" | "recordConfirmedSale", args: readonly unknown[], gas: bigint) {
  const client = relayerClient()!;
  const call = { account: client.account, address: contractAddresses.salesLedger, abi: salesLedgerAbi, functionName, args } as const;
  const { result } = await publicClient.simulateContract({ ...call, gas } as never);
  // QIE has all of these already. The poller fills in where.
  if (functionName === "sealSales" && (result as unknown) === 0n) return null;
  const hash = await sendInTurn(() => client.writeContract({ ...call, gas } as never));
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 45_000 });
  if (receipt.status !== "success") throw new Error(`${functionName} failed on QIE`);
  return receipt;
}

/// Reads this contract's events, from the poller or straight after sending.
export async function applyLedgerLog(to: Repository, log: { eventName: string; args: any; transactionHash: Hex; blockNumber: bigint }) {
  const a = log.args;
  if (log.eventName === "SaleSealed") await db.quickSale.updateMany({ where: { id: { in: idsOfRef(a.saleRef) }, merchantWallet: a.merchant, ledgerTx: null }, data: { ledgerTx: log.transactionHash } });
  if (log.eventName === "SaleRemoved") await db.quickSale.updateMany({ where: { id: { in: idsOfRef(a.saleRef) }, merchantWallet: a.merchant, removedTx: null }, data: { removedTx: log.transactionHash } });
  if (log.eventName === "SaleConfirmed") {
    await db.pendingSale.updateMany({ where: { saleRef: a.saleRef.toLowerCase(), merchant: a.merchant }, data: { ledgerTx: log.transactionHash } });
    await handlePaymentRecorded(to, {
      receiptId: `L${a.saleId}`,
      merchant: a.merchant,
      payer: a.customer,
      amount: a.amount,
      invoiceRef: a.saleRef,
      timestamp: a.timestamp,
      tier: 1,
      method: 2,
      repaidToPool: 0n,
      txHash: log.transactionHash,
      blockNumber: log.blockNumber,
    });
  }
}
const applyAll = async (logs: Log[]) => {
  const events = parseEventLogs({ abi: salesLedgerAbi, logs });
  // A batch is one transaction, so all its sales are updated together.
  const sealed = events.filter((e) => e.eventName === "SaleSealed");
  for (const shop of new Set(sealed.map((e) => e.args.merchant))) {
    const refs = sealed.filter((e) => e.args.merchant === shop).flatMap((e) => idsOfRef(e.args.saleRef));
    await db.quickSale.updateMany({ where: { id: { in: refs }, merchantWallet: shop, ledgerTx: null }, data: { ledgerTx: sealed[0].transactionHash } });
  }
  for (const log of events) if (log.eventName !== "SaleSealed") await applyLedgerLog(repo, log as never);
};

const due = () => ({ OR: [{ ledgerTried: null }, { ledgerTried: { lt: new Date(Date.now() - RETRY_MS) } }] });

async function sendConfirmed(w: PendingSale): Promise<void> {
  const [offer, saved, kept] = await Promise.all([
    db.saleSeller.findUnique({ where: { id: `${w.merchant}:${w.saleRef}`.toLowerCase() } }),
    db.payment.findFirst({ where: { merchantWallet: w.merchant, invoiceRef: w.saleRef }, select: { txHash: true } }),
    db.quickSale.findUnique({ where: { id: w.saleRef.slice(2) }, select: { cancelledAt: true } }),
  ]);
  if (saved) return void (await db.pendingSale.update({ where: { saleRef: w.saleRef }, data: { ledgerTx: saved.txHash } }));
  if (!offer?.memberWallet || offer.amount !== w.amount || kept?.cancelledAt) return;
  const seal = offer.proof ? sealOf(offer.proof) : `0x${"0".repeat(64)}`;
  const receipt = await send("recordConfirmedSale", [w.merchant, w.customer, BigInt(w.amount), w.saleRef, BigInt(w.deadline), w.customerSig, seal], 500_000n);
  await applyAll(receipt!.logs);
}

async function sealBatch(rows: QuickSale[]): Promise<void> {
  // A sale the customer also confirmed is on QIE already.
  const refs = rows.filter((r) => r.id.length === 64).map((r) => `0x${r.id}`);
  const done = new Map((refs.length ? await db.payment.findMany({ where: { invoiceRef: { in: refs } }, select: { invoiceRef: true, merchantWallet: true, txHash: true } }) : []).map((p) => [`${p.merchantWallet}:${p.invoiceRef}`, p.txHash]));
  const full = new Set<string>();
  for (const shop of new Set(rows.map((r) => r.merchantWallet))) {
    const today = await db.quickSale.count({ where: { merchantWallet: shop, ledgerTx: { not: null }, ledgerTried: { gte: new Date(Date.now() - 86_400_000) } } });
    if (today >= SHOP_DAILY) full.add(shop);
  }
  const sales = [];
  for (const r of rows) {
    if (full.has(r.merchantWallet)) continue;
    const tx = done.get(`${r.merchantWallet}:0x${r.id}`);
    if (tx) {
      await db.quickSale.update({ where: { id: r.id }, data: { ledgerTx: tx } });
      continue;
    }
    const record = r.proof ?? plainRecord(r, "sale");
    // Kept before it is sent: a seal is worth nothing without its record.
    if (!r.proof) await db.quickSale.update({ where: { id: r.id }, data: { proof: record } });
    sales.push({ merchant: getAddress(r.merchantWallet), saleRef: ledgerRef(r.id), seal: sealOf(record), soldAt: BigInt(Math.floor(r.createdAt.getTime() / 1000)) });
  }
  if (!sales.length) return;
  const receipt = await send("sealSales", [sales], 200_000n + 60_000n * BigInt(sales.length));
  if (receipt) await applyAll(receipt.logs);
}

/// A confirmed sale goes out with its confirmation. If that never worked, the
/// customer's signature has run out for example, it is sealed like the others.
const sealable = () => ({ ledgerTx: null, cancelledAt: null, AND: [{ OR: [{ confirmedAt: null }, { confirmedAt: { lt: new Date(Date.now() - 2 * 86_400_000) } }] }, due()] });
const removable = () => ({ ledgerTx: { not: null }, cancelledAt: { not: null }, removedTx: null, ...due() });
const confirmable = () => ({ ledger: true, ledgerTx: null, createdAt: { gte: new Date(Date.now() - 31 * 86_400_000) }, ...due() });

async function step(): Promise<number> {
  const [confirmed, toSeal, removed] = await Promise.all([
    db.pendingSale.findMany({ where: confirmable(), orderBy: { createdAt: "asc" }, take: 10 }),
    db.quickSale.findMany({ where: sealable(), orderBy: { createdAt: "asc" }, take: BATCH }),
    db.quickSale.findMany({ where: removable(), orderBy: { cancelledAt: "asc" }, take: 5 }),
  ]);
  const now = new Date();
  // Marked first, so one that keeps failing waits its turn and never blocks the rest.
  await Promise.all([
    confirmed.length && db.pendingSale.updateMany({ where: { saleRef: { in: confirmed.map((c) => c.saleRef) } }, data: { ledgerTried: now } }),
    toSeal.length + removed.length && db.quickSale.updateMany({ where: { id: { in: [...toSeal, ...removed].map((q) => q.id) } }, data: { ledgerTried: now } }),
  ]);
  const guard = (what: string, go: () => Promise<void>) => go().catch((e) => logError("ledger", new Error(`${what}: ${(e as { shortMessage?: string }).shortMessage ?? (e as Error).message}`)));
  for (const w of confirmed) await guard("confirmed sale", () => sendConfirmed(w));
  if (toSeal.length) await guard("sales", () => sealBatch(toSeal));
  for (const q of removed)
    await guard("removal", async () => {
      const record = q.removedProof ?? plainRecord(q, "removal");
      if (!q.removedProof) await db.quickSale.update({ where: { id: q.id }, data: { removedProof: record } });
      const receipt = await send("markRemoved", [getAddress(q.merchantWallet), ledgerRef(q.id), sealOf(record)], 150_000n);
      await applyAll(receipt!.logs);
      // Nothing to mark there when the sale is kept in the older contract.
      await db.quickSale.updateMany({ where: { id: q.id, removedTx: null }, data: { removedTx: receipt!.transactionHash } });
    });
  return confirmed.length + toSeal.length + removed.length;
}

/// Sends everything that waits. Only one server does it at a time.
export async function flushLedger(maxMs = 35_000): Promise<{ ran: boolean; waiting: number }> {
  if (!ledgerOn()) return { ran: false, waiting: 0 };
  const waiting = async () => {
    const [a, b, c] = await Promise.all([db.pendingSale.count({ where: confirmable() }), db.quickSale.count({ where: sealable() }), db.quickSale.count({ where: removable() })]);
    return a + b + c;
  };
  const start = Date.now();
  const left = await waiting();
  if (!left) return { ran: true, waiting: 0 };
  // The last of the fees is kept for opening shops. Sales wait here meanwhile.
  const balance = await publicClient.getBalance({ address: relayerClient()!.account.address });
  if (balance < lowBalanceWei()) return { ran: false, waiting: left };
  if (!(await acquireLease(start, LEASE, LEASE_MS))) return { ran: false, waiting: left };
  try {
    while (Date.now() - start < maxMs && (await step()));
  } finally {
    await releaseLease(LEASE);
  }
  return { ran: true, waiting: await waiting() };
}
