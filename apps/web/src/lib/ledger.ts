"use client";

import { API_BASE } from "./config";
import { postAction, type ActionSigner } from "./appActions";
import { saveFile } from "./debtText";

let timer: ReturnType<typeof setTimeout> | null = null;

/// Tells Veriga there is a new sale for QIE. Nothing waits for the answer, and if
/// the phone goes offline here, the server's own job sends the sale later.
export function sendToQie(tries = 5, delay = 600) {
  if (typeof window === "undefined" || timer) return;
  timer = setTimeout(async () => {
    timer = null;
    try {
      const r = (await (await fetch(`${API_BASE}/ledger/flush`, { method: "POST", keepalive: true })).json()) as { waiting?: number };
      if (r.waiting && tries > 1) sendToQie(tries - 1, 6_000);
    } catch {
      if (tries > 1) sendToQie(tries - 1, 10_000);
    }
  }, delay);
}

export interface SaleProof {
  shop: string;
  saleRef: string;
  record: string;
  seal: string;
  txHash: string;
  contract: string;
}

/// Opens the envelope for one sale, as a file the owner can hand to a lender.
export async function downloadProof(s: ActionSigner, id: string) {
  const p = await postAction<SaleProof>("/growth/quick/proof", s, "quick.proof", { id });
  const text = [
    "VERIGA SALE PROOF",
    "",
    "This file shows the amount of one sale. Share it only with someone who should see it.",
    "",
    `Shop: ${p.shop}`,
    `Sale: ${p.saleRef}`,
    `Seal on QIE: ${p.seal}`,
    `Transaction: https://mainnet.qie.digital/tx/${p.txHash}`,
    `Contract: ${p.contract}`,
    "",
    "Signed record (one line, copy it exactly):",
    p.record,
    "",
    "How to check it: on the contract page, call verifyRecord with the shop, the sale and the signed record.",
    "The answer is true only if this is exactly what was sealed on that day.",
    "",
  ].join("\n");
  saveFile(`veriga-sale-${id.slice(0, 8)}.txt`, text);
}
