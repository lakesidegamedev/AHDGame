/**
 * Seeded competitors fill player and economy-preview markets without duplicates.
 * seedNppCorporations follows preset access and excludes planned economies. Every
 * competitor opens at the standard size for its lane. Miners are bounded by the
 * deposit they work.
 */

import { isBackgroundInPreset } from "@/lib/world/eraRoster";
import {
  isRpBackgroundCountry,
  isRpMode,
  RP_CAPITAL_STATES,
  type RegionMode,
} from "@/lib/world/rp/rpModeManifest";
import { scaleRpOpeningProfile } from "@/lib/world/rp/rpRegionRollup";
import { isExcludedPreset, type PresetExclusions } from "@/lib/seeds/presetExclusions";
import type { Db } from "mongodb";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import {
  chooseSeedExtractionSite,
  rankDistinctExtractionStrategiesInState,
  rankSeedExtractionSites,
  supportedDailyRevenueForStrategy,
} from "@/lib/extraction/rules/seedPlacement";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { Corporation } from "@/lib/db/types/corporation";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporations";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import {
  getPresetEnablementCountries,
  getPresetEnablementTier,
} from "@/lib/admin/seed/seedCountryGameStates";
import { scheduledMarketizationLevel } from "@/lib/economy/rules/commandEconomy";
import { DUAL_TRACK_CEILING } from "@/lib/constants/commandEconomyTables";
import { loadNppNameContext } from "@/lib/npp/generator";
import { batchSpawnNppCorporations, NPP_CAPITAL_STATES } from "@/lib/admin/spawnNppCorporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { statesCollection } from "@/lib/db/repositories/states";
import { selectContiguousRegions } from "@/lib/admin/seed/rules/contiguousRegions";
import {
  nppOpeningSlotProfile2027,
  nppOpeningStrategy2027,
  selectOpeningAnchorState2027,
} from "@/lib/admin/seed/rules/nppOpeningProfile";

/** Share of a deposit's supported daily revenue granted to each seeded miner. */
const SEED_EXTRACTION_DEPOSIT_REVENUE_SHARE = 0.25;

/** Seeded NPP competitors per sector for 2027-default (avoids Turn-0 HHI 10,000). */
export const NPP_CORPS_PER_SECTOR_2027 = 3;

/** Contiguous matching-type opening sectors per seeded 2027 NPP competitor. */
export const NPP_CONTIGUOUS_SECTORS_2027 = 6;

export interface NppCorpCountryPlan {
  countryId: CountryId;
  /** NPP corps to spawn per sector type (1 = player-enabled, 2 = econ-preview). */
  perSectorCount: number;
  /** HQ region for every corp in this country. */
  hqState: string;
}

/**
 * Presets that do NOT spawn NPP market corporations; every other preset does.
 *
 * Spawning corporations is an economy change, so leaving a preset out is a
 * decision that carries a reason here.
 */
export const NPP_CORP_SPAWN_EXCLUSIONS: PresetExclusions = {
  "2023-default": "no decision has been made to give this era NPP market corporations",
  empty: "variant of the 2019 world that has never spawned NPP corporations",
  "2019-no-parties": "variant of the 2019 world that has never spawned NPP corporations",
};

/**
 * Presets whose NPP-run countries do NOT open with one competitor per market;
 * every other preset gets one.
 */
export const NPP_RUN_COUNTRY_SPAWN_EXCLUSIONS: PresetExclusions = {
  "1953-default": "keeps the market it shipped with",
  "1979-default": "keeps the market it shipped with",
  "1991-default": "keeps the market it shipped with",
  "1999-default": "keeps the market it shipped with",
  "2007-default": "keeps the market it shipped with",
  "2019-default": "keeps the market it shipped with",
  "2023-default": "keeps the market it shipped with",
  empty: "variant of the 2019 world",
  "2019-no-parties": "variant of the 2019 world",
};

export const spawnsNppCorporations = (preset: string) =>
  !isExcludedPreset(NPP_CORP_SPAWN_EXCLUSIONS, preset);

export const spawnsRunCountryCompetitors = (preset: string) =>
  !isExcludedPreset(NPP_RUN_COUNTRY_SPAWN_EXCLUSIONS, preset);

/**
 * The per-country NPP market-corp spawn policy for a preset. Pure — no DB
 * access — so the seed step and the `spawn-npp-all` admin route share one
 * source of truth. Returns `[]` for presets that do not spawn NPP corps.
 */
export function nppCorpSpawnPlan(
  preset: string,
  startingYear: number,
  regionMode: RegionMode = "full"
): NppCorpCountryPlan[] {
  if (!spawnsNppCorporations(preset)) return [];
  const mapped = getPresetEnablementCountries(preset);
  if (!mapped) return [];

  // US runs off the global GameState and is excluded from the enablement map,
  // but every era simulates it in full.
  const usId = COUNTRY_CONFIGS.US.id;
  // Background countries run no corporations.
  const countries: CountryId[] = [usId, ...mapped].filter((countryId) =>
    isRpMode(regionMode)
      ? !isRpBackgroundCountry(preset, countryId, regionMode)
      : !isBackgroundInPreset(preset, countryId)
  );
  const plan: NppCorpCountryPlan[] = [];

  for (const countryId of countries) {
    let perSectorCount: number;
    if (preset === "2027-default") {
      perSectorCount = NPP_CORPS_PER_SECTOR_2027;
    } else if (countryId === usId) {
      perSectorCount = 1;
    } else {
      const tier = getPresetEnablementTier(preset, countryId);
      if (!tier) continue;
      // 1953 opened most of Europe to players without shrinking the markets it
      // shipped with; only the UK has always run one competitor there.
      const keepsTwo = preset === "1953-default" && countryId !== COUNTRY_CONFIGS.UK.id;
      perSectorCount = tier.enabledForPlayers
        ? keepsTwo
          ? 2
          : 1
        : tier.economyPreview
          ? 2
          : spawnsRunCountryCompetitors(preset)
            ? 1
            : 0;
    }
    if (perSectorCount === 0) continue;

    // Market economies only — planned economies get their SOEs from the budget
    // seeders. The dial captures China migrating across eras (command in 1953,
    // market by 2019) without a per-preset country list.
    if (scheduledMarketizationLevel(countryId, startingYear) < DUAL_TRACK_CEILING) {
      continue;
    }

    const hqState = isRpMode(regionMode)
      ? (RP_CAPITAL_STATES[countryId] ?? NPP_CAPITAL_STATES[countryId])
      : NPP_CAPITAL_STATES[countryId];
    if (!hqState) continue;

    plan.push({ countryId, perSectorCount, hqState });
  }

  return plan;
}

export interface SeedNppCorporationsResult {
  totalSpawned: number;
  byCountry: Record<string, number>;
}

/**
 * Fill missing NPP competitors per market without duplicating completed markets.
 */
export async function seedNppCorporations(
  db: Db,
  preset: string,
  startingYear: number,
  log: (msg: string) => void = () => {},
  regionMode: RegionMode = "full"
): Promise<SeedNppCorporationsResult> {
  const plan = nppCorpSpawnPlan(preset, startingYear, regionMode);
  const rpActive = isRpMode(regionMode);
  const byCountry: Record<string, number> = {};
  let totalSpawned = 0;
  const nppContext = await loadNppNameContext(db);

  // One market per operating lane, stored under its canonical identity.
  const sectorMarkets = OPERATING_SECTOR_TYPES.map((lane) => {
    return {
      type: lane,
    };
  });

  for (const { countryId, perSectorCount } of plan) {
    const resourceRows =
      preset === "2027-default" ||
      (preset === "1991-default" && ["US", "UK", "JP"].includes(countryId))
        ? await stateResourceCapacityCollection(db)
            .find({ countryId })
            .project<Pick<StateResourceCapacity, "stateId" | "resources">>({
              stateId: 1,
              resources: 1,
            })
            .toArray()
        : [];
    const extractionSite =
      preset === "1991-default" && ["US", "UK", "JP"].includes(countryId)
        ? chooseSeedExtractionSite(resourceRows)
        : null;
    const rankedExtractionSites =
      preset === "2027-default" ? rankSeedExtractionSites(resourceRows) : [];
    const existing = await corporationsCollection(db)
      .find({ ceoType: "npp", countryId })
      .project<Pick<Corporation, "type">>({
        type: 1,
      })
      .toArray();
    const countryRegionIds =
      preset === "2027-default"
        ? (
            await statesCollection(db)
              .find({ countryId })
              .project<{ _id: string; gdp?: number }>({ gdp: 1 })
              .toArray()
          )
            .sort((a, b) => (b.gdp ?? 0) - (a.gdp ?? 0) || a._id.localeCompare(b._id))
            .map((s) => s._id)
        : [];
    const extractionRegionIds =
      preset === "2027-default" && rankedExtractionSites.length > 0
        ? rankedExtractionSites
            .map((site) => site.stateId)
            .filter((id) => countryRegionIds.includes(id))
        : countryRegionIds;
    const extractionSiteByState = new Map(
      rankedExtractionSites.map((site) => [site.stateId, site])
    );
    const resolvedExtractionRegionIds =
      extractionRegionIds.length > 0 ? extractionRegionIds : countryRegionIds;
    let countrySpawned = 0;
    for (let marketIndex = 0; marketIndex < sectorMarkets.length; marketIndex++) {
      const market = sectorMarkets[marketIndex]!;
      const present = existing.filter((corp) => corp.type === market.type).length;
      const missing = Math.max(0, perSectorCount - present);
      if (missing === 0) continue;
      const isDepositExtraction =
        preset === "2027-default" &&
        market.type === "extraction" &&
        rankedExtractionSites.length > 0;
      const candidatePool =
        market.type === "extraction" ? resolvedExtractionRegionIds : countryRegionIds;
      const headquartersPlans =
        candidatePool.length > 0
          ? Array.from({ length: missing }, (_, i) => {
              const baseProfile = nppOpeningSlotProfile2027(countryId, present + i);
              const profile = rpActive
                ? scaleRpOpeningProfile(baseProfile, candidatePool.length)
                : baseProfile;
              if (isDepositExtraction) {
                const site = rankedExtractionSites[(present + i) % rankedExtractionSites.length]!;
                const siteStates = selectContiguousRegions({
                  countryId,
                  startStateId: site.stateId,
                  targetCount: profile.sectorCount,
                  allowedRegionIds: candidatePool,
                });
                const stateResources = resourceRows.find(
                  (r) => r.stateId === site.stateId
                )?.resources;
                const singleRegionStrategies =
                  rpActive && candidatePool.length === 1
                    ? rankDistinctExtractionStrategiesInState(stateResources)
                    : [];
                const diversifiedStrategy =
                  singleRegionStrategies.length > 0
                    ? singleRegionStrategies[(present + i) % singleRegionStrategies.length]
                    : undefined;
                const selectedStrategy = diversifiedStrategy ?? site.strategyId;
                const selectedSupportedRevenue =
                  (diversifiedStrategy
                    ? supportedDailyRevenueForStrategy(stateResources, diversifiedStrategy)
                    : null) ?? site.supportedDailyRevenue;
                const maxRevenue =
                  (selectedSupportedRevenue / getEraUnitScale(preset)) *
                  SEED_EXTRACTION_DEPOSIT_REVENUE_SHARE;
                return {
                  headquartersState: site.stateId,
                  additionalSectorStates: siteStates.slice(1).filter((id) => {
                    const extra = extractionSiteByState.get(id);
                    return (
                      extra !== undefined &&
                      extra.strategyId === site.strategyId &&
                      extra.supportedDailyRevenue >=
                        site.supportedDailyRevenue * SEED_EXTRACTION_DEPOSIT_REVENUE_SHARE
                    );
                  }),
                  plantsPerSector: profile.plantsPerSector,
                  startingCapitalAnchor: profile.startingCapitalAnchor,
                  priceOpeningEarnings: true,
                  initialStrategyId: selectedStrategy,
                  maximumStartingRevenue: maxRevenue,
                };
              }
              const anchor =
                selectOpeningAnchorState2027(candidatePool, marketIndex, perSectorCount, i) ??
                candidatePool[0]!;
              const cluster = selectContiguousRegions({
                countryId,
                startStateId: anchor,
                targetCount: profile.sectorCount,
                allowedRegionIds: candidatePool,
              });
              const openingStrategy =
                preset === "2027-default"
                  ? nppOpeningStrategy2027(market.type, present + i)
                  : undefined;
              return {
                headquartersState: cluster[0]!,
                additionalSectorStates: cluster.slice(1),
                plantsPerSector: profile.plantsPerSector,
                startingCapitalAnchor: profile.startingCapitalAnchor,
                priceOpeningEarnings: true,
                ...(openingStrategy ? { initialStrategyId: openingStrategy } : {}),
              };
            })
          : undefined;
      const extractionCap =
        market.type === "extraction" && extractionSite
          ? (extractionSite.supportedDailyRevenue / getEraUnitScale(preset)) *
            SEED_EXTRACTION_DEPOSIT_REVENUE_SHARE
          : undefined;
      const maximumStartingRevenue = extractionCap;
      const spawned = await batchSpawnNppCorporations(db, countryId, {
        perSectorCount: missing,
        sectorMarkets: [market],
        nppContext,
        ...(headquartersPlans ? { headquartersPlans } : {}),
        ...(market.type === "extraction" && extractionSite
          ? {
              headquartersState: extractionSite.stateId,
              initialStrategyId: extractionSite.strategyId,
            }
          : {}),
        ...(maximumStartingRevenue !== undefined ? { maximumStartingRevenue } : {}),
      });
      if (spawned.length !== missing) {
        throw new Error(
          `NPP seed incomplete: ${countryId}/${market.type} expected ${missing} competitors, created ${spawned.length}`
        );
      }
      countrySpawned += spawned.length;
    }
    byCountry[countryId] = countrySpawned;
    totalSpawned += countrySpawned;
    log(
      `[seedNppCorporations] ${countryId}: completed ${sectorMarkets.length} markets, spawned ${countrySpawned} competitors`
    );
  }

  log(
    `[seedNppCorporations] seeded ${totalSpawned} NPP corps across ${
      Object.keys(byCountry).length
    } countries`
  );
  return { totalSpawned, byCountry };
}
