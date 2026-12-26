import type { DebtRecord } from "./api";
import { formatTyped } from "./money";

export const isLate = (d: DebtRecord) => Boolean(d.dueAt && new Date(d.dueAt).getTime() < Date.now());
export const dueDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/// A polite reminder in the shop's language. The shop reads it in WhatsApp and
/// sends it: Veriga never messages anyone by itself.
export function reminderText(d: DebtRecord, shop: string, link: string, t: (key: string) => string): string {
  const fill = (key: string, values: Record<string, string>) => t(key).replace(/\{(\w+)\}/g, (_, k) => values[k] ?? "");
  return [
    fill("r.hello", { name: d.customerLabel ?? "", shop, left: formatTyped({ currency: d.currency, amount: d.balance }) }).replace(" ,", ","),
    d.note && fill("r.for", { note: d.note }),
    d.dueAt && fill(isLate(d) ? "r.wasDue" : "r.due", { date: dueDate(d.dueAt) }),
    d.rebate?.state === "open" && fill("r.off", { amount: formatTyped({ currency: d.currency, amount: d.rebate.amount }) }),
    `${t("r.see")} ${link}`,
  ]
    .filter(Boolean)
    .join(" ");
}

const day = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
};

/// Quotes a cell, and stops a spreadsheet from running typed text as a formula.
const cell = (v: string | number) => {
  if (typeof v === "number") return String(v);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
};

const status = (d: DebtRecord) => (d.cancelledAt ? "Cancelled" : d.settledAt ? "Paid" : isLate(d) ? "Late" : d.paid > 0 ? "Part paid" : "Open");

/// The whole book as a file that opens in Excel or Google Sheets.
export function debtsCsv(debts: DebtRecord[]): string {
  const head = ["Type", "Name", "What for", "Currency", "Total", "Discount given", "Paid", "Left", "Waiting to be confirmed", "Status", "Written on", "Pay by", "Confirmed on", "Finished on", "Payments"];
  const rows = debts.map((d) => [
    d.direction === "supplier" ? "I owe" : "They owe me",
    d.customerLabel ?? "",
    d.note,
    d.currency,
    d.total,
    d.rebate?.state === "given" ? d.rebate.amount : 0,
    d.paid,
    d.balance,
    d.waiting,
    status(d),
    day(d.createdAt),
    day(d.dueAt),
    day(d.confirmedAt),
    day(d.cancelledAt ?? d.settledAt),
    d.payments.map((p) => `${day(p.at)}: ${p.amount}${p.state === "confirmed" ? "" : ` (${p.state === "waiting" ? "waiting" : "not received"})`}`).join("; "),
  ]);
  return csvFile([head, ...rows]);
}

/// The mark at the start tells Excel the file holds letters like ẹ and ₦.
export const csvFile = (rows: (string | number)[][]) => "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";

export function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
