"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { countryUrl } from "@/lib/urls";

export function CountryCrisisVisibility({
  countryId,
  children,
}: {
  countryId: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  return pathname?.startsWith(`${countryUrl(countryId)}/region/`) ? null : children;
}
