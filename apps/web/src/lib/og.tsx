import { ImageResponse } from "next/og";

/// Branded link previews for WhatsApp, X and Telegram. When someone shares a
/// shop or a receipt, the chat shows a card with the shop's real numbers.
export const OG_SIZE = { width: 1200, height: 630 };

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://veriga.xyz";

export async function apiJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${SITE}/api${path}`, { next: { revalidate: 300 } });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

export function profileName(uri: string | null | undefined): { name: string; category?: string; city?: string } {
  const prefix = "data:application/json;base64,";
  if (uri?.startsWith(prefix)) {
    try {
      const p = JSON.parse(Buffer.from(uri.slice(prefix.length), "base64").toString("utf8"));
      return { name: p.name || "Shop", category: p.category, city: p.city };
    } catch {
      // fall through
    }
  }
  return { name: uri?.replace(/^ipfs:\/\//, "") || "Shop" };
}

export function ogCard(opts: { eyebrow: string; title: string; subtitle?: string; big?: string; bigLabel?: string; chips?: string[] }) {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 64,
          color: "white",
          background: "linear-gradient(135deg, #1b1446 0%, #3b1f8f 55%, #2f6bff 100%)",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", fontSize: 38, fontWeight: 800 }}>Veriga</div>
          <div style={{ display: "flex", fontSize: 24, padding: "8px 20px", borderRadius: 999, background: "rgba(255,255,255,0.14)" }}>✓ Verified on QIE</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 28, color: "#c9c2ff", letterSpacing: 2, textTransform: "uppercase" }}>{opts.eyebrow}</div>
          <div style={{ display: "flex", fontSize: 76, fontWeight: 800, lineHeight: 1.05, marginTop: 10 }}>{opts.title.slice(0, 40)}</div>
          {opts.subtitle && <div style={{ display: "flex", fontSize: 32, color: "#ddd8ff", marginTop: 12 }}>{opts.subtitle.slice(0, 70)}</div>}
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between" }}>
          <div style={{ display: "flex", gap: 14 }}>
            {(opts.chips ?? []).slice(0, 3).map((c) => (
              <div key={c} style={{ display: "flex", fontSize: 26, padding: "10px 20px", borderRadius: 16, background: "rgba(255,255,255,0.12)" }}>
                {c}
              </div>
            ))}
          </div>
          {opts.big && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
              <div style={{ display: "flex", fontSize: 96, fontWeight: 800, lineHeight: 1 }}>{opts.big}</div>
              {opts.bigLabel && <div style={{ display: "flex", fontSize: 26, color: "#ddd8ff" }}>{opts.bigLabel}</div>}
            </div>
          )}
        </div>
      </div>
    ),
    OG_SIZE
  );
}
