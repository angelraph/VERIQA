import { describe, expect, it } from "vitest";
import { ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult } from "viem";
import { paymentReceiptsAbi } from "@veriga/shared";
import { revertReason } from "../src/relayer/revert";

function revertWith(errorName: string) {
  const data = encodeErrorResult({ abi: paymentReceiptsAbi, errorName } as never);
  const cause = new ContractFunctionRevertedError({ abi: paymentReceiptsAbi, data, functionName: "recordConfirmedSale" });
  return new ContractFunctionExecutionError(cause, { abi: paymentReceiptsAbi, functionName: "recordConfirmedSale", args: [] });
}

describe("revertReason", () => {
  it("names the contract error so the app can explain it", () => {
    for (const name of ["InvalidMerchantSignature", "SaleRefUsed", "SignatureExpired", "SelfSale"]) {
      expect(revertReason(revertWith(name), "x")).toContain(name);
    }
  });

  it("falls back for unknown errors", () => {
    expect(revertReason(new Error("boom"), "sale would revert")).toBe("sale would revert");
    expect(revertReason({ shortMessage: "rpc down" }, "x")).toBe("rpc down");
  });
});
