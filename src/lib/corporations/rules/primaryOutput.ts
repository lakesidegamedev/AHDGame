import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";

/** The good a site mainly makes under its current method, or null when it makes none. */
export function primaryOutputCommodity(site: {
  sectorType: string;
  strategyId?: string | null;
}): string | null {
  const strategies = SECTOR_STRATEGIES[site.sectorType as keyof typeof SECTOR_STRATEGIES];
  const strategy = strategies?.find((s) => s.id === (site.strategyId || "standard"));
  if (!strategy) return null;
  for (const [commodity, rate] of Object.entries(strategy.supply))
    if (typeof rate === "number" && rate > 0) return commodity;
  return null;
}
