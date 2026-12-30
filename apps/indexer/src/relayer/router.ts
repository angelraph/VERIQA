import { revertReason } from "./revert";
import { Router } from "express";
import { isAddress, isHex, getAddress, formatEther, verifyTypedData, type Hex } from "viem";
import { activeChain, paymentReceiptsAbi, verigaForwarderAbi, merchantRegistryAbi, erc20Abi, contractAddresses, QUSDC_ADDRESS, receiptsDomain, SALE_TYPES } from "@veriga/shared";
import { db } from "../db";
import { publicClient } from "../chainClient";
import { checkForwardCall, gasTopUpDecision, type Target } from "./policy";
import { SharedRateLimiter } from "./sharedLimiter";
import { notifyMerchant } from "../growth/push";
import { localLabel, saveLocalAmount } from "../growth/saleLocal";
import { isWrittenDown, MAX_ONCHAIN_UNITS, MAX_RECORD_UNITS, noteTeamConfirmation } from "../growth/team";
import { ledgerOn } from "../ledger";
import { later } from "../background";
import { syncNow } from "../sync";
import { relayerClient, sendInTurn } from "./client";
import { innerReason, recordedSale, recentlyOpened } from "./again";

/// Gas relayer: merchants and customers sign with keys on their phones, and the
/// relayer submits and pays the QIE gas. It can never act without their
/// signatures (the forwarder and the contracts check them on-chain).
export const relayRouter = Router();

const perSigner = new SharedRateLimiter("signer", Number(process.env.RELAY_LIMIT_PER_SIGNER_HOUR ?? 600), 3_600_000);
const perCustomer = new SharedRateLimiter("customer", Number(process.env.RELAY_LIMIT_PER_CUSTOMER_HOUR ?? 20), 3_600_000);
const global = new SharedRateLimiter("global", Number(process.env.RELAY_LIMIT_GLOBAL_DAY ?? 20_000), 86_400_000);

function addresses(): Record<Target, string> {
  return {
    merchantRegistry: contractAddresses.merchantRegistry,
    paymentReceipts: contractAddresses.paymentReceipts,
    workingCapitalPool: contractAddresses.workingCapitalPool,
  };
}

relayRouter.get("/status", async (_req, res) => {
  const client = relayerClient();
  if (!client || !contractAddresses.forwarder) {
    res.json({ enabled: false });
    return;
  }
  try {
    const balance = await publicClient.getBalance({ address: client.account.address });
    res.json({ enabled: true, relayer: client.account.address, balanceQIE: formatEther(balance), forwarder: contractAddresses.forwarder });
  } catch {
    res.json({ enabled: true, relayer: client.account.address, balanceQIE: null, forwarder: contractAddresses.forwarder });
  }
});

relayRouter.get("/nonce/:address", async (req, res) => {
  if (!isAddress(req.params.address) || !contractAddresses.forwarder) {
    res.status(400).json({ error: "bad address or relayer not configured" });
    return;
  }
  try {
    const nonce = await publicClient.readContract({
      address: contractAddresses.forwarder,
      abi: verigaForwarderAbi,
      functionName: "nonces",
      args: [getAddress(req.params.address)],
    });
    res.json({ nonce: nonce.toString() });
  } catch {
    res.status(502).json({ error: "Could not reach QIE. Try again." });
  }
});

interface ForwardBody {
  from: string;
  to: string;
  value: string;
  gas: string;
  deadline: string;
  data: string;
  signature: string;
}

relayRouter.post("/forward", async (req, res) => {
  const client = relayerClient();
  if (!client || !contractAddresses.forwarder) {
    res.status(503).json({ error: "relayer not configured" });
    return;
  }
  const b = req.body as ForwardBody;
  if (!b || !isAddress(b.from) || !isAddress(b.to) || !isHex(b.data) || !isHex(b.signature)) {
    res.status(400).json({ error: "malformed request" });
    return;
  }
  const request = {
    from: getAddress(b.from),
    to: getAddress(b.to),
    value: BigInt(b.value ?? "0"),
    gas: BigInt(b.gas),
    deadline: Number(b.deadline),
    data: b.data as Hex,
    signature: b.signature as Hex,
  };
  const policy = checkForwardCall(request.to, request.data, request.value, request.gas, addresses());
  if (!policy.ok) {
    res.status(403).json({ error: policy.reason });
    return;
  }
  if (!(await perSigner.take(request.from)) || !(await global.take("all"))) {
    res.status(429).json({ error: "rate limited" });
    return;
  }

  try {
    const valid = await publicClient.readContract({
      address: contractAddresses.forwarder,
      abi: verigaForwarderAbi,
      functionName: "verify",
      args: [request],
    });
    if (!valid) {
      const done = policy.functionName === "registerMerchant" ? await recentlyOpened(request.from) : null;
      if (done) {
        res.json({ txHash: done, call: policy.functionName });
        return;
      }
      res.status(400).json({ error: "signature, nonce or deadline invalid" });
      return;
    }
    // Simulate first so the relayer never pays for a call that reverts inside.
    const { request: sim } = await publicClient.simulateContract({
      account: client.account,
      address: contractAddresses.forwarder,
      abi: verigaForwarderAbi,
      functionName: "execute",
      args: [request],
    });
    // QIE's eth_estimateGas undercounts calls that go through the forwarder,
    // so the limit is set explicitly: the signed inner gas plus overhead.
    const hash = await sendInTurn(() => client.writeContract({ ...sim, gas: request.gas + 150_000n }));
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (receipt.status !== "success") {
      res.status(422).json({ error: "The transaction reverted on-chain.", txHash: hash });
      return;
    }
    later(req, syncNow());
    res.json({ txHash: hash, call: policy.functionName });
  } catch (err: any) {
    const done = policy.functionName === "registerMerchant" ? await recentlyOpened(request.from) : null;
    if (done) {
      res.json({ txHash: done, call: policy.functionName });
      return;
    }
    const reason = (await innerReason(policy.target, request)) ?? revertReason(err, "call would revert");
    console.error("[relay] call refused:", reason);
    res.status(422).json({ error: reason });
  }
});

interface SaleBody {
  merchant: string;
  customer: string;
  amount: string;
  saleRef: string;
  deadline: string;
  merchantSignature: string;
  customerSignature: string;
  /** What the shop typed in its own currency. Unsigned, so it is checked. */
  local?: unknown;
}

/// One-tap cash sale: both signatures arrive together from the customer's phone.
relayRouter.post("/sale", async (req, res) => {
  const client = relayerClient();
  if (!client || !contractAddresses.paymentReceipts) {
    res.status(503).json({ error: "relayer not configured" });
    return;
  }
  const b = req.body as SaleBody;
  if (
    !b ||
    !isAddress(b.merchant) ||
    !isAddress(b.customer) ||
    !isHex(b.saleRef) ||
    b.saleRef.length !== 66 ||
    !isHex(b.merchantSignature) ||
    !isHex(b.customerSignature)
  ) {
    res.status(400).json({ error: "malformed sale" });
    return;
  }
  if (!(await perSigner.take(b.merchant)) || !(await perCustomer.take(b.customer)) || !(await global.take("all"))) {
    res.status(429).json({ error: "rate limited" });
    return;
  }
  try {
    const { request: sim } = await publicClient.simulateContract({
      account: client.account,
      address: contractAddresses.paymentReceipts,
      abi: paymentReceiptsAbi,
      functionName: "recordConfirmedSale",
      args: [
        getAddress(b.merchant),
        getAddress(b.customer),
        BigInt(b.amount),
        b.saleRef as Hex,
        BigInt(b.deadline),
        b.merchantSignature as Hex,
        b.customerSignature as Hex,
      ],
    });
    // Both signatures just passed the simulation, so this is a real sale. Saved
    // alongside the transaction, so it adds no waiting and can't block it.
    const saving = saveLocalAmount(b.merchant, b.saleRef, BigInt(b.amount), b.local);
    const hash = await sendInTurn(() => client.writeContract({ ...sim, gas: 600_000n }));
    // The simulation already passed, so the sale is all but certain. Don't keep
    // the customer staring at a spinner: answer within 20s even if QIE is slow.
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 20_000 }).catch(() => null);
    const local = await saving;
    if (!receipt) {
      res.json({ txHash: hash, pending: true });
      return;
    }
    if (receipt.status !== "success") {
      const before = await recordedSale(b);
      if (before) {
        res.json({ txHash: before });
        return;
      }
      res.status(422).json({ error: "The sale could not be recorded on-chain.", txHash: hash });
      return;
    }
    // Tell the owner straight away, even when they are away from the shop, and
    // bring the sale into their lists. The customer waits for neither.
    const usd = Number(BigInt(b.amount)) / 1e6;
    later(req, syncNow());
    const telling = notifyMerchant(getAddress(b.merchant), {
      title: `New sale: ${local ? localLabel(local) : `$${usd.toFixed(2)}`}`,
      body: "A customer just confirmed it. It is on QIE now and nobody can erase it.",
      url: "/dashboard/today",
      tag: `sale-${b.saleRef.slice(2, 14)}`,
    });
    if (!later(req, telling)) await telling;
    res.json({ txHash: hash });
  } catch (err: any) {
    const reason = revertReason(err, "sale would revert");
    // The network dropped after the first try worked, and the phone sent it again.
    const before = reason.includes("SaleRefUsed") ? await recordedSale(b) : null;
    if (before) {
      res.json({ txHash: before });
      return;
    }
    console.error("[relay] sale refused:", reason, b.merchant, b.customer);
    res.status(422).json({ error: reason });
  }
});

/// Wallet-app shops: some wallets sign typed data in a way QIE rejects, so the
/// QR carries no shop signature. The customer's confirmation waits here until
/// the shop's own wallet saves it with recordAttestedSale (msg.sender is the
/// shop, so no shop signature is needed). The customer's signature is checked
/// now, so junk never reaches the shop's phone.
relayRouter.post("/pending", async (req, res) => {
  const b = req.body as Omit<SaleBody, "merchantSignature">;
  if (!b || !isAddress(b.merchant) || !isAddress(b.customer) || !isHex(b.saleRef) || b.saleRef.length !== 66 || !isHex(b.customerSignature)) {
    res.status(400).json({ error: "malformed sale" });
    return;
  }
  if (!(await perCustomer.take(b.customer))) {
    res.status(429).json({ error: "rate limited" });
    return;
  }
  let amount: bigint, deadline: bigint;
  try {
    amount = BigInt(b.amount);
    deadline = BigInt(b.deadline);
  } catch {
    res.status(400).json({ error: "malformed sale" });
    return;
  }
  // When the shop signed for this exact sale first, Veriga puts it on QIE by
  // itself, whatever its size. The older contract stops at $5,000 and needs the
  // shop's own key.
  const writtenDown = amount > 0n && (await isWrittenDown(getAddress(b.merchant), b.saleRef, amount));
  if (amount <= 0n || amount > MAX_RECORD_UNITS || (amount > MAX_ONCHAIN_UNITS && !writtenDown)) {
    res.status(400).json({ error: "AmountTooLarge" });
    return;
  }
  if (deadline < BigInt(Math.floor(Date.now() / 1000))) {
    res.status(400).json({ error: "SignatureExpired" });
    return;
  }
  if (getAddress(b.customer) === getAddress(b.merchant)) {
    res.status(400).json({ error: "SelfSale" });
    return;
  }
  const merchant = getAddress(b.merchant);
  const customer = getAddress(b.customer);
  const ok = await verifyTypedData({
    address: customer,
    domain: receiptsDomain(activeChain.id, contractAddresses.paymentReceipts as Hex),
    types: { SaleConfirmation: SALE_TYPES.SaleConfirmation },
    primaryType: "SaleConfirmation",
    message: { merchant, customer, amount, saleRef: b.saleRef as Hex, deadline },
    signature: b.customerSignature as Hex,
  }).catch(() => false);
  if (!ok) {
    res.status(400).json({ error: "InvalidCustomerSignature" });
    return;
  }
  const saleRef = b.saleRef.toLowerCase();
  const existing = await db.pendingSale.findUnique({ where: { saleRef } });
  if (existing && existing.customer !== customer) {
    res.status(409).json({ error: "SaleRefUsed" });
    return;
  }
  const auto = writtenDown && ledgerOn();
  if (!existing) {
    await db.pendingSale.create({ data: { ledger: auto, saleRef, merchant, customer, amount: amount.toString(), deadline: deadline.toString(), customerSig: b.customerSignature } });
  }
  const local = await saveLocalAmount(merchant, saleRef, amount, b.local);
  const soldBy = await noteTeamConfirmation(merchant, saleRef, amount);
  const label = local ? localLabel(local) : `$${(Number(amount) / 1e6).toFixed(2)}`;
  const telling = notifyMerchant(merchant, {
    title: soldBy ? `${soldBy} sold ${label}` : `Customer confirmed ${label}`,
    body: auto || amount > MAX_ONCHAIN_UNITS ? "The customer confirmed it. It is in your sales record." : soldBy ? "The customer confirmed it. Open Veriga to save it on QIE." : "Open Veriga and approve it in your wallet to save it on QIE.",
    url: soldBy || auto || amount > MAX_ONCHAIN_UNITS ? "/dashboard/today" : "/sell",
    tag: `pending-${saleRef.slice(2, 14)}`,
  });
  if (!later(req, telling)) await telling;
  res.json({ ok: true, auto });
});

relayRouter.get("/pending/:saleRef", async (req, res) => {
  const p = await db.pendingSale.findUnique({ where: { saleRef: String(req.params.saleRef).toLowerCase() } });
  if (!p) {
    res.status(404).json({ error: "not confirmed yet" });
    return;
  }
  res.json({ customer: p.customer, amount: p.amount, deadline: p.deadline, customerSignature: p.customerSig });
});

/// Tiny QIE top-up so a phone-only shop can move its own QUSDC out. The shop's
/// phone signs the transfer itself; this only covers its gas. See
/// gasTopUpDecision for why it is safe to leave open.
relayRouter.post("/gas", async (req, res) => {
  const client = relayerClient();
  if (!client || !contractAddresses.merchantRegistry) {
    res.status(503).json({ error: "relayer not configured" });
    return;
  }
  const addr = req.body?.address;
  if (!isAddress(addr)) {
    res.status(400).json({ error: "bad address" });
    return;
  }
  const wallet = getAddress(addr);
  if (!(await perSigner.take(`gas:${wallet}`)) || !(await global.take("all"))) {
    res.status(429).json({ error: "rate limited" });
    return;
  }
  try {
    const [isMerchant, qieWei, qusdcUnits] = await Promise.all([
      publicClient.readContract({ address: contractAddresses.merchantRegistry, abi: merchantRegistryAbi, functionName: "isMerchant", args: [wallet] }),
      publicClient.getBalance({ address: wallet }),
      publicClient.readContract({ address: QUSDC_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
    ]);
    const decision = gasTopUpDecision({ isMerchant: Boolean(isMerchant), qieWei, qusdcUnits: qusdcUnits as bigint });
    if (!decision.ok) {
      res.status(403).json({ error: decision.reason });
      return;
    }
    const hash = await sendInTurn(() => client.sendTransaction({ to: wallet, value: decision.amountWei, gas: 21_000n }));
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (receipt.status !== "success") {
      res.status(422).json({ error: "The top-up did not go through.", txHash: hash });
      return;
    }
    res.json({ txHash: hash, amountQIE: formatEther(decision.amountWei) });
  } catch (err: any) {
    res.status(502).json({ error: err?.shortMessage ?? "Could not reach QIE. Try again." });
  }
});
