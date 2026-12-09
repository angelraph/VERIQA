import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Status",
  description: "Live health of Veriga: the app, chain sync, the gas relayer, the database and the latest sale.",
};

export default function StatusLayout({ children }: { children: React.ReactNode }) {
  return children;
}
