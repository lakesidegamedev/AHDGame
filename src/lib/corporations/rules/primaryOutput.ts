import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";

interface ProducingSite {
  sectorType: string;
  strategyId?: string | null;
}

/** Every good a site makes under its current method, its main good first. */
export function outputCommodities(site: ProducingSite): string[] {
  const strategies = SECTOR_STRATEGIES[site.sectorType as keyof typeof SECTOR_STRATEGIES];
  const strategy = strategies?.find((s) => s.id === (site.strategyId || "standard"));
  return Object.entries(strategy?.supply ?? {}).flatMap(([commodity, rate]) =>
    typeof rate === "number" && rate > 0 ? [commodity] : []
  );
}

/** The good a site mainly makes under its current method, or null when it makes none. */
export function primaryOutputCommodity(site: ProducingSite): string | null {
  return outputCommodities(site)[0] ?? null;
}
