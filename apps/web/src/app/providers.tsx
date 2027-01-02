"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { useState, type ReactNode } from "react";
import { wagmiConfig } from "@/lib/wagmi";
import { useErrorReports } from "@/lib/reportError";
import { useScrollTop } from "@/lib/scrollTop";
import { InstallPopup, useServiceWorker } from "@/components/InstallApp";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  useServiceWorker();
  useErrorReports();
  useScrollTop();

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        {children}
        <InstallPopup />
      </QueryClientProvider>
    </WagmiProvider>
  );
}
