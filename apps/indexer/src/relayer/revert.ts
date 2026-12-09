import { BaseError, ContractFunctionRevertedError } from "viem";

/// viem's shortMessage only says "The contract function X reverted." The
/// custom error name (SelfSale, SaleRefUsed, ...) sits deeper in the cause
/// chain. The app translates those names into plain words, so pass it on.
export function revertReason(err: unknown, fallback: string): string {
  if (err instanceof BaseError) {
    const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      const name = reverted.data?.errorName ?? reverted.reason;
      if (name) return `${err.shortMessage} ${name}`;
    }
    return err.shortMessage || fallback;
  }
  return (err as { shortMessage?: string })?.shortMessage ?? fallback;
}
