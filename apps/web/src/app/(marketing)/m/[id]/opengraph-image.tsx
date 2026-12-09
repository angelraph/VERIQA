import { apiJson, ogCard, profileName, OG_SIZE } from "@/lib/og";

export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "A shop's verified sales record on Veriga";

type M = {
  profileURI: string;
  qieName: string | null;
  trustScore: number;
  scoreBreakdown: { settledTxCount: number; attestedTxCount: number; distinctCustomers: number };
};

export default async function Image({ params }: { params: { id: string } }) {
  const m = await apiJson<M>(`/merchants/${encodeURIComponent(decodeURIComponent(params.id))}`);
  if (!m) return ogCard({ eyebrow: "Shop on Veriga", title: "Every sale on record", subtitle: "Confirmed by customers, saved on QIE" });
  const p = profileName(m.profileURI);
  const sales = m.scoreBreakdown.settledTxCount + m.scoreBreakdown.attestedTxCount;
  return ogCard({
    eyebrow: [p.category, p.city].filter(Boolean).join(" · ") || "Shop on Veriga",
    title: m.qieName ?? p.name,
    subtitle: "Every sale confirmed by the customer. Nobody can change it.",
    big: String(m.trustScore),
    bigLabel: "trust score",
    chips: [`${sales} verified sale${sales === 1 ? "" : "s"}`, `${m.scoreBreakdown.distinctCustomers} customer${m.scoreBreakdown.distinctCustomers === 1 ? "" : "s"}`],
  });
}
