import { fallback, http, createConfig } from "wagmi";
import { injected } from "wagmi/connectors";
import { qieMainnet, readUrls } from "@veriga/shared";

/// QIE Wallet announces itself through EIP-6963 (rdns "me.qiewallet"), which
/// wagmi discovers automatically alongside any other installed wallet. The
/// generic injected() connector covers in-app browsers that only expose
/// window.ethereum.
export const wagmiConfig = createConfig({
  chains: [qieMainnet],
  connectors: [injected({ shimDisconnect: true })],
  multiInjectedProviderDiscovery: true,
  transports: {
    [qieMainnet.id]: fallback(readUrls(process.env.NEXT_PUBLIC_QIE_RPC).map((u) => http(u, { timeout: 6_000, retryCount: 0 })), { retryCount: 1 }),
  },
  // How often to look for a finished transaction.
  pollingInterval: 1_500,
  ssr: true,
});

export const QIE_WALLET_RDNS = "me.qiewallet";

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
