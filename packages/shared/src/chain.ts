import type { Chain } from "viem";

export const qieMainnet: Chain = {
  id: 1990,
  name: "QIE Mainnet",
  nativeCurrency: { name: "QIE", symbol: "QIE", decimals: 18 },
  rpcUrls: {
    default: { http: [1, 2, 3, 4, 5].map((n) => `https://rpc${n}mainnet.qie.digital/`) },
  },
  blockExplorers: {
    default: { name: "QIE Mainnet Explorer", url: "https://mainnet.qie.digital" },
  },
};

export const qieTestnet: Chain = {
  id: 1983,
  name: "QIE Testnet",
  nativeCurrency: { name: "QIE", symbol: "QIE", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc1testnet.qie.digital/"] },
  },
  blockExplorers: {
    default: { name: "QIE Testnet Explorer", url: "https://testnet.qie.digital" },
  },
};

/// Mainnet is the deploy/runtime target throughout this project.
export const activeChain = qieMainnet;

/// Where to read QIE from, best first. If one server is slow or down, the next one
/// answers. A custom address (a test network, for example) is used alone.
export function readUrls(preferred?: string): string[] {
  const all = activeChain.rpcUrls.default.http;
  const same = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
  if (!preferred) return [...all];
  if (!all.some((u) => same(u, preferred))) return [preferred];
  return [preferred, ...all.filter((u) => !same(u, preferred))];
}

export const QUSDC_ADDRESS = "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5" as const;
export const QUSDC_DECIMALS = 6;
