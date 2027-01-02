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

export function supportedDailyRevenueForStrategy(
  resources: Partial<Record<ExtractableResource, number>> | null | undefined,
  strategyId: string
): number | null {
  if (!resources) return null;
  const strategy = SECTOR_STRATEGIES.extraction.find((row) => row.id === strategyId);
  if (!strategy || !isUngatedStrategy(strategy)) return null;
  const ceilings = Object.entries(strategy.supply)
    .filter(([, rate]) => rate > 0)
    .map(([key, rate]) => {
      const resource = key as ExtractableResource;
      return ((resources[resource] ?? 0) * COMMODITY_BASE_PRICES[resource]) / rate;
    });
  if (ceilings.length === 0) return null;
  const supported = Math.min(...ceilings);
  return Number.isFinite(supported) && supported > 0 ? supported : null;
}

/** Every region that can support one recipe, richest first. */
export function rankStrategySites(
  regions: readonly {
    stateId: string;
    resources: Partial<Record<ExtractableResource, number>>;
  }[],
  strategyId: string
): SeedExtractionSite[] {
  return regions
    .flatMap(({ stateId, resources }) => {
      const supportedDailyRevenue = supportedDailyRevenueForStrategy(resources, strategyId);
      return supportedDailyRevenue === null ? [] : [{ stateId, strategyId, supportedDailyRevenue }];
    })
    .sort(
      (a, b) =>
        b.supportedDailyRevenue - a.supportedDailyRevenue || a.stateId.localeCompare(b.stateId)
    );
}

/**
 * Valid focused ungated extraction strategy IDs a single region's deposits
 * can support, ordered descending by supported daily revenue.
 */
export function rankDistinctExtractionStrategiesInState(
  resources: Partial<Record<ExtractableResource, number>> | null | undefined
): string[] {
  if (!resources) return [];
  const candidates: { id: string; supportedDailyRevenue: number }[] = [];
  for (const strategy of SECTOR_STRATEGIES.extraction) {
    if (!isUngatedStrategy(strategy) || strategy.id === "standard") continue;
    const ceilings = Object.entries(strategy.supply)
      .filter(([, rate]) => rate > 0)
      .map(([key, rate]) => {
        const resource = key as ExtractableResource;
        return ((resources[resource] ?? 0) * COMMODITY_BASE_PRICES[resource]) / rate;
      });
    if (ceilings.length === 0) continue;
    const supportedDailyRevenue = Math.min(...ceilings);
    if (Number.isFinite(supportedDailyRevenue) && supportedDailyRevenue > 0) {
      candidates.push({ id: strategy.id, supportedDailyRevenue });
    }
  }
  return candidates
    .sort((a, b) => b.supportedDailyRevenue - a.supportedDailyRevenue || a.id.localeCompare(b.id))
    .map((candidate) => candidate.id);
}
