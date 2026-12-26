import type { ReactNode } from "react";
import { CorporationsIntlBoundary } from "@/i18n/CorporationsIntlBoundary";

export default function MarketLayout({ children }: { children: ReactNode }) {
  return <CorporationsIntlBoundary>{children}</CorporationsIntlBoundary>;
}
