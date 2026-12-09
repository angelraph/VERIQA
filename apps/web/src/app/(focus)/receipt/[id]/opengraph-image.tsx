import { apiJson, ogCard, profileName, OG_SIZE } from "@/lib/og";

export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "A receipt confirmed on Veriga";

type R = {
  amountUSD: number;
  tier: "settled" | "attested";
  timestamp: string;
  merchant: { profileURI: string; qieName: string | null };
};

export default async function Image({ params }: { params: { id: string } }) {
  const r = await apiJson<R>(`/receipts/${encodeURIComponent(params.id)}`);
  if (!r) return ogCard({ eyebrow: "Receipt", title: "Confirmed on Veriga", subtitle: "Saved on QIE, nobody can change it" });
  const shop = r.merchant.qieName ?? profileName(r.merchant.profileURI).name;
  return ogCard({
    eyebrow: `Receipt #${params.id}`,
    title: shop,
    subtitle: r.tier === "settled" ? "Paid in crypto on QIE" : "Cash sale, confirmed by the customer",
    big: `$${r.amountUSD.toFixed(2)}`,
    bigLabel: new Date(r.timestamp).toUTCString().slice(5, 16),
    chips: ["Can't be faked", "Can't be erased"],
  });
}
