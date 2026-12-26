import type { ReactNode } from "react";
import { CorporationsIntlBoundary } from "@/i18n/CorporationsIntlBoundary";

export default function CommodityDetailLayout({ children }: { children: ReactNode }) {
  return <CorporationsIntlBoundary>{children}</CorporationsIntlBoundary>;
}
