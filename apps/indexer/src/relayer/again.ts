import { decodeFunctionData, getAddress, parseEventLogs, type Hex } from "viem";
import { contractAddresses, merchantRegistryAbi, paymentReceiptsAbi, workingCapitalPoolAbi } from "@veriga/shared";
import { publicClient } from "../chainClient";
import { db } from "../db";
import { syncNow } from "../sync";
import type { Target } from "./policy";
import { revertReason } from "./revert";

/// A phone on a weak network can lose the answer and send the same thing again.
/// These find what the first try already did, so the person sees "done" instead
/// of an error.

type Sale = { merchant: string; customer: string; amount: string; saleRef: string };

/// The transaction of this exact sale, by this same customer, if QIE has it.
export async function recordedSale(b: Sale): Promise<string | null> {
  const find = async () =>
    (await db.payment.findFirst({
      where: { merchantWallet: getAddress(b.merchant), payer: getAddress(b.customer), invoiceRef: b.saleRef.toLowerCase(), amount: BigInt(b.amount).toString() },
      select: { txHash: true },
    }))?.txHash ?? null;
  try {
    const saved = await find();
    if (saved) return saved;
    await syncNow().catch(() => undefined);
    return await find();
  } catch {
    return null;
  }
}

/// The transaction that opened this shop, if that was in the last few minutes.
/// Older than that, it is a shop trying to open twice, which is a real refusal.
export async function recentlyOpened(wallet: Hex): Promise<string | null> {
  if (!contractAddresses.merchantRegistry) return null;
  try {
    const head = await publicClient.getBlockNumber();
    const logs = await publicClient.getLogs({ address: contractAddresses.merchantRegistry, fromBlock: head > 200n ? head - 200n : 0n, toBlock: head });
    const opened = parseEventLogs({ abi: merchantRegistryAbi, logs, eventName: "MerchantRegistered" }) as unknown as { args: { wallet: string }; transactionHash: string }[];
    return opened.find((l) => l.args.wallet.toLowerCase() === wallet.toLowerCase())?.transactionHash ?? null;
  } catch {
    return null;
  }
}

const ABIS = { merchantRegistry: merchantRegistryAbi, paymentReceipts: paymentReceiptsAbi, workingCapitalPool: workingCapitalPoolAbi } as const;

/// The forwarder only says "FailedInnerCall". Asking the contract itself, as the
/// forwarder does, gives the real reason, which the app can put in plain words.
export async function innerReason(target: Target, request: { from: Hex; to: Hex; data: Hex }): Promise<string | null> {
  try {
    const abi = ABIS[target] as any;
    const { functionName, args } = decodeFunctionData({ abi, data: request.data });
    await publicClient.simulateContract({ account: contractAddresses.forwarder as Hex, address: request.to, abi, functionName, args, dataSuffix: request.from } as never);
    return null;
  } catch (e) {
    return revertReason(e, "") || null;
  }
}
