/// Shop profiles are stored on-chain as a small base64 JSON data: URI.
export interface ShopProfileLite {
  name: string;
  category?: string;
  city?: string;
  currency?: string;
  /// Wallet of the shop whose customer screen brought this shop in.
  ref?: string;
}

const PREFIX = "data:application/json;base64,";

export function decodeProfileURI(uri: string | null | undefined): ShopProfileLite {
  if (!uri) return { name: "Shop" };
  if (uri.startsWith(PREFIX)) {
    try {
      const p = JSON.parse(Buffer.from(uri.slice(PREFIX.length), "base64").toString("utf8")) as ShopProfileLite;
      return { ...p, name: typeof p.name === "string" && p.name ? p.name : "Shop" };
    } catch {
      // fall through
    }
  }
  return { name: uri.replace(/^ipfs:\/\//, "") || "Shop" };
}

export function referrerOf(uri: string | null | undefined): string | null {
  const ref = decodeProfileURI(uri).ref;
  return typeof ref === "string" && /^0x[0-9a-fA-F]{40}$/.test(ref) ? ref.toLowerCase() : null;
}
