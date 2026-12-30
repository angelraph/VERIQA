import { getAddress, isAddress } from "viem";
import { db } from "../db";

/// The older receipts contract refuses a cash sale above this. SalesLedger has no limit.
export const MAX_ONCHAIN_UNITS = 5_000n * 1_000_000n;
/// The shop's own record goes far higher. This is there to catch a slip of the finger.
export const MAX_RECORD_UNITS = 100_000_000n * 1_000_000n;

export const memberId = (shop: string, member: string) => `${shop}:${member}`.toLowerCase();

/// The team row, only when the owner approved this person and hasn't removed them.
export async function memberOf(shop: unknown, member: string) {
  if (typeof shop !== "string" || !isAddress(shop)) return null;
  const m = await db.teamMember.findUnique({ where: { id: memberId(getAddress(shop), member) } });
  return m?.approvedAt && !m.removedAt ? m : null;
}

export async function isWrittenDown(merchant: string, saleRef: string, amount: bigint): Promise<boolean> {
  const offer = await db.saleSeller.findUnique({ where: { id: `${merchant}:${saleRef}`.toLowerCase() } });
  return Boolean(offer?.memberWallet && offer.amount === amount.toString());
}

/// A customer confirmed a sales person's QR. It is written into the shop's own
/// list at once, so the owner sees it before it is saved on QIE. Once
/// it is on QIE it is counted only there. Returns who sold it.
export async function noteTeamConfirmation(merchant: string, saleRef: string, amount: bigint): Promise<string | null> {
  const offer = await db.saleSeller.findUnique({ where: { id: `${merchant}:${saleRef}`.toLowerCase() } });
  if (!offer?.memberWallet || offer.amount !== amount.toString()) return null;
  const id = saleRef.slice(2).toLowerCase();
  const confirmedAt = new Date();
  await db.quickSale.upsert({
    where: { id },
    // The seller may already have saved it, or removed it by mistake.
    update: { confirmedAt, cancelledAt: null },
    create: {
      id,
      merchantWallet: offer.merchantWallet,
      memberWallet: offer.memberWallet,
      amount: offer.amount,
      localCurrency: offer.localCurrency,
      localAmount: offer.localAmount,
      seller: offer.seller || null,
      confirmedAt,
    },
  });
  return offer.seller || null;
}
