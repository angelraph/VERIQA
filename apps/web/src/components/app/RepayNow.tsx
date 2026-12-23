"use client";

import { useState } from "react";
import { useReadContract, useWriteContract, usePublicClient } from "wagmi";
import { createWalletClient, encodeFunctionData, formatUnits, http, parseUnits, type Hex } from "viem";
import { erc20Abi, QUSDC_ADDRESS, activeChain, workingCapitalPoolAbi } from "@veriga/shared";
import { useIdentity } from "@/lib/identity";
import { useEnsureQie } from "@/lib/qieChain";
import { API_BASE, ADDR } from "@/lib/config";
import { formatUSD } from "@/lib/money";
import { Button, ErrorText, TxLink } from "@/components/ui";

// Below this much QIE, a phone key can't pay for its own transaction.
const LOW_QIE = 300_000_000_000_000n; // 0.0003 QIE

/// Lets a shop pay its advance back early from the QUSDC it holds, instead of
/// waiting for crypto sales to repay it bit by bit. Repaying in full closes the
/// advance and doubles the shop's next limit, exactly like automatic repayment.
export function RepayNow({ outstanding, onDone }: { outstanding: bigint; onDone: () => void }) {
  const id = useIdentity();
  const pc = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { ensureQie } = useEnsureQie();
  const addr = id.address;

  const qusdc = useReadContract({
    address: QUSDC_ADDRESS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: addr ? [addr] : undefined,
    query: { enabled: Boolean(addr), refetchInterval: 10_000 },
  });
  const bal = (qusdc.data as bigint | undefined) ?? 0n;
  const most = bal < outstanding ? bal : outstanding;

  const [amount, setAmount] = useState("");
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [paid, setPaid] = useState<Hex | null>(null);

  let units = 0n;
  try {
    units = amount ? parseUnits(amount, 6) : most;
  } catch {
    units = 0n;
  }
  if (units > outstanding) units = outstanding;

  async function repay() {
    if (!addr || !ADDR.pool) return;
    setError(null);
    setPaid(null);
    try {
      const allowance = (await pc!.readContract({ address: QUSDC_ADDRESS, abi: erc20Abi, functionName: "allowance", args: [addr, ADDR.pool] })) as bigint;
      const approveData = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [ADDR.pool, units] });
      const repayData = encodeFunctionData({ abi: workingCapitalPoolAbi, functionName: "repay", args: [addr, units] });

      let send: (to: `0x${string}`, data: Hex) => Promise<Hex>;
      if (id.mode === "wallet") {
        await ensureQie();
        send = async (to, data) => {
          setStep("Confirm in your wallet");
          return to === QUSDC_ADDRESS
            ? writeContractAsync({ address: QUSDC_ADDRESS, abi: erc20Abi, functionName: "approve", args: [ADDR.pool, units], gas: 120_000n })
            : writeContractAsync({ address: ADDR.pool!, abi: workingCapitalPoolAbi, functionName: "repay", args: [addr, units], gas: 300_000n });
        };
      } else {
        const acct = id.device!;
        const have = await pc!.getBalance({ address: acct.address });
        if (have < LOW_QIE) {
          setStep("Getting a little QIE for the network fee");
          const r = await fetch(`${API_BASE}/relay/gas`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: acct.address }) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error ?? "The network fee top-up failed. Try again.");
        }
        const wc = createWalletClient({ account: acct, chain: activeChain, transport: http(activeChain.rpcUrls.default.http[0]) });
        send = (to, data) => wc.sendTransaction({ to, data, gas: to === QUSDC_ADDRESS ? 120_000n : 300_000n });
      }

      if (allowance < units) {
        const h = await send(QUSDC_ADDRESS, approveData);
        setStep("Allowing the pool to take the repayment");
        const rc = await pc!.waitForTransactionReceipt({ hash: h });
        if (rc.status !== "success") throw new Error("The approval reverted on QIE. Nothing was paid.");
      }
      const hash = await send(ADDR.pool, repayData);
      setStep("Waiting for QIE to confirm");
      const rc = await pc!.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new Error("The repayment reverted on QIE. Your money did not move.");
      setPaid(hash);
      setAmount("");
      qusdc.refetch();
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setStep(null);
    }
  }

  return (
    <div className="mt-5 rounded-2xl bg-canvas p-4 ring-1 ring-ink-200">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">Pay back now</h3>
        <span className="text-xs text-ink-500">You hold {formatUSD(Number(formatUnits(bal, 6)))} QUSDC</span>
      </div>
      <p className="mt-1 text-xs text-ink-500">
        No need to wait for sales. Pay any part from your QUSDC. Paying it all closes the advance and doubles your next limit.
      </p>
      <div className="mt-3 flex gap-2">
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          inputMode="decimal"
          placeholder={formatUnits(most, 6)}
          className="input"
          aria-label="Repayment amount"
        />
        <Button onClick={repay} loading={step !== null} disabled={step !== null || units === 0n || units > bal}>
          {step ?? "Pay back"}
        </Button>
      </div>
      {bal === 0n && <p className="mt-2 text-xs text-ink-500">Your shop holds no QUSDC right now, so crypto sales will repay this automatically.</p>}
      {id.mode === "device" && bal > 0n && <p className="mt-2 text-xs text-ink-500">If your phone has no QIE for the network fee, Veriga adds a tiny amount first.</p>}
      {paid && (
        <p className="mt-3 text-sm text-mint-600">
          Paid. <TxLink hash={paid} label="See it on QIE" />
        </p>
      )}
      <ErrorText error={error} />
    </div>
  );
}
