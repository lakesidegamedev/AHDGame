/** Seed miners choose a region and recipe supported by actual deposits. */
import { COMMODITY_BASE_PRICES, type ExtractableResource } from "@/lib/constants/commodities";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { isUngatedStrategy } from "@/lib/constants/techTree/strategyAvailability";

export interface SeedExtractionSite {
  stateId: string;
  strategyId: string;
  supportedDailyRevenue: number;
}

/**
 * Best ungated extraction recipe per region, sorted by supported daily revenue
 * descending. Regions with no positive supported revenue are omitted.
 */
export function rankSeedExtractionSites(
  regions: readonly {
    stateId: string;
    resources: Partial<Record<ExtractableResource, number>>;
  }[]
): SeedExtractionSite[] {
  const sites: SeedExtractionSite[] = [];
  for (const region of regions) {
    let bestForRegion: SeedExtractionSite | null = null;
    for (const strategy of SECTOR_STRATEGIES.extraction) {
      if (!isUngatedStrategy(strategy)) continue;
      const ceilings = Object.entries(strategy.supply)
        .filter(([, rate]) => rate > 0)
        .map(([key, rate]) => {
          const resource = key as ExtractableResource;
          return ((region.resources[resource] ?? 0) * COMMODITY_BASE_PRICES[resource]) / rate;
        });
      if (ceilings.length === 0) continue;
      const supportedDailyRevenue = Math.min(...ceilings);
      if (
        Number.isFinite(supportedDailyRevenue) &&
        supportedDailyRevenue > (bestForRegion?.supportedDailyRevenue ?? 0)
      ) {
        bestForRegion = { stateId: region.stateId, strategyId: strategy.id, supportedDailyRevenue };
      }
    }
    if (bestForRegion) sites.push(bestForRegion);
  }
  return sites.sort(
    (a, b) =>
      b.supportedDailyRevenue - a.supportedDailyRevenue || a.stateId.localeCompare(b.stateId)
  );
}

export function chooseSeedExtractionSite(
  regions: readonly {
    stateId: string;
    resources: Partial<Record<ExtractableResource, number>>;
  }[]
): SeedExtractionSite | null {
  return rankSeedExtractionSites(regions)[0] ?? null;
}
