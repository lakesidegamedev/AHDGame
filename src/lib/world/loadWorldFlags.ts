import type { Db } from "mongodb";
import { loadNationalGdpPerCapitaIndex } from "@/lib/campaigns/nationalGdpBasis";
import { loadEuropeanTreatyContext } from "@/lib/internationalOrganizations/europeanIntegration/service";
import { readIntegrationLadder } from "@/lib/internationalOrganizations/europeanIntegration/ladderService";
import {
  treatyOptions,
  type EuropeanTreatyOption,
} from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { canRatifyMaastricht } from "@/lib/internationalOrganizations/europeanIntegration/rules";
import { loadCampaignPriceLevel } from "@/lib/campaigns/campaignCurrency";
import type { GameState } from "@/lib/db/types/gameState";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  euroAdoptionRefusal,
  euroConsentedCountries,
  euroMemberCurrencies,
  type EuroMonetaryUnion,
} from "@/lib/currency/euro/rules";
import { resolveGameYear } from "@/lib/era/era";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import {
  RESET_V2_COUNTRIES,
  resetSystemVersionsForCountry,
  resetSystemVersionsFrom,
  type ResetSystem,
  type ResetSystemVersion,
} from "@/lib/resetVersions/rules";
import { FOUNDING_GENERAL_HOURS, FOUNDING_PRIMARY_HOURS } from "@/lib/elections/canonicalCycle";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { RegionMode } from "@/lib/world/rp/rpModeManifest";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import type { StrategyRecipeSettings } from "@/lib/corporations/rules/strategyUnitMix";
import { consumerEconomyShare } from "@/lib/market/producerMarket/consumerEconomyRules";
import { extractionRebalanceShare } from "@/lib/extraction/rules/extractionRebalance";

export interface WorldFlagsPayload {
  /** What each country's legislature may currently decide about European treaties. */
  europeanTreatyOptions: Record<string, EuropeanTreatyOption[]>;
  preset: string;
  campaignPriceLevel: number;
  nationalGdpPerCapita: Record<string, number>;
  eurozoneEnabled: boolean;
  euroMemberCurrencies: CurrencyCode[];
  euroMonetaryUnion?: EuroMonetaryUnion;
  euroAdoptionEligibleCountries: CountryId[];
  currentYear: number | null;
  currentEraId: string | null;
  startingYear: number | null;
  incomeBandIndexByCountry: Partial<Record<string, number>> | null;
  incomeStartVintages: Partial<Record<string, string>> | null;
  resetV2Countries: readonly string[];
  resetSystemVersions: Record<ResetSystem, ResetSystemVersion>;
  startingPartiesMode: "default" | "none" | "no-npps";
  foundingRound: { primaryEndTurn: number; generalEndTurn: number } | null;
  regionMode?: RegionMode;
  strategyRecipe?: StrategyRecipeSettings;
}

const WORLD_FLAGS_CACHE_TTL_MS = 30_000;
const worldFlagsCache = new Map<string, { value: WorldFlagsPayload; expiresAt: number }>();

function getCacheDbName(db: Db): string | null {
  const name = (db as { databaseName?: unknown }).databaseName;
  return typeof name === "string" && name.length > 0 ? name : null;
}

export function invalidateWorldFlagsCache(dbName?: string): void {
  if (dbName) {
    worldFlagsCache.delete(dbName);
    return;
  }
  worldFlagsCache.clear();
}

export function resetWorldFlagsCacheForTests(): void {
  worldFlagsCache.clear();
}

/**
 * Turns the founding round's races close on, while it runs. Every founding race
 * is spawned on the round's first turn with the same fixed windows (see
 * canonicalCycle's pre-iteration branch), so the dates follow from that turn.
 */
function foundingRound(gs: Pick<GameState, "preIteration"> | null) {
  const round = gs?.preIteration;
  if (!round?.active || !Number.isInteger(round.startedTurn)) return null;
  const primaryHours = round.primaryHours ?? FOUNDING_PRIMARY_HOURS;
  const generalHours = round.generalHours ?? FOUNDING_GENERAL_HOURS;
  const primaryEndTurn = round.startedTurn + primaryHours;
  return { primaryEndTurn, generalEndTurn: primaryEndTurn + generalHours };
}

export async function loadWorldFlags(db: Db): Promise<WorldFlagsPayload> {
  const [gs, treaty, campaignPriceLevel, nationalGdpIndex, config] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          preset: 1,
          europeanLadder: 1,
          eurozoneEnabled: 1,
          euroAdoptedCountries: 1,
          euroMonetaryUnion: 1,
          currentTurn: 1,
          currentYear: 1,
          currentEraId: 1,
          startingYear: 1,
          incomeBandIndexByCountry: 1,
          incomeStartVintages: 1,
          metricsSystemVersion: 1,
          legislationSystemVersion: 1,
          cabinetSystemVersion: 1,
          demographicsSystemVersion: 1,
          resetWorldId: 1,
          resetVersionSeeds: 1,
          startingPartiesMode: 1,
          preIteration: 1,
          regionMode: 1,
          hardwareInputReliefStartTurn: 1,
        },
      }
    ),
    loadEuropeanTreatyContext(db),
    loadCampaignPriceLevel(db),
    loadNationalGdpPerCapitaIndex(db),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          producerConsumerEconomyStage: 1,
          producerConsumerEconomyStartTurn: 1,
          producerExtractionRebalanceStage: 1,
          producerExtractionRebalanceStartTurn: 1,
        },
      }
    ),
  ]);

  const ladder = readIntegrationLadder(gs);
  const europeanTreatyOptions: Record<string, EuropeanTreatyOption[]> = {};
  if (ladder) {
    for (const countryId of COUNTRY_ORDER) {
      const options = treatyOptions(ladder, countryId, gs?.currentTurn ?? 0);
      if (options.length > 0) europeanTreatyOptions[countryId] = options;
    }
  } else if (treaty && canRatifyMaastricht(treaty.date, treaty.state.stage)) {
    for (const member of treaty.members)
      europeanTreatyOptions[member] = [
        { treaty: "maastricht", action: "ratify" },
        { treaty: "maastricht", action: "reject" },
      ];
  }
  const euroState = { ...gs, eurozoneEnabled: gs?.eurozoneEnabled ?? true };
  const euroAdoptionEligibleCountries = COUNTRY_ORDER.filter(
    (countryId) =>
      !euroAdoptionRefusal({
        countryId,
        year: gs ? (resolveGameYear(gs) ?? 0) : 0,
        europeanMembers: treaty?.members ?? [],
        europeanStage: treaty?.state.stage,
        consentedCountries: euroConsentedCountries(euroState),
        union: gs?.euroMonetaryUnion,
      })
  );
  const resetSystemVersions = resetSystemVersionsFrom(gs, RESET_V2_READY);
  const resetV2Countries = RESET_V2_COUNTRIES.filter(
    (countryId) => resetSystemVersionsForCountry(gs, RESET_V2_READY, countryId).metrics === "v2"
  );

  const currentTurn = gs?.currentTurn ?? 0;
  const strategyRecipe = {
    currentTurn,
    consumerShare: consumerEconomyShare(
      config?.producerConsumerEconomyStage,
      config?.producerConsumerEconomyStartTurn,
      currentTurn
    ),
    rebalanceShare: extractionRebalanceShare(
      config?.producerExtractionRebalanceStage,
      config?.producerExtractionRebalanceStartTurn,
      currentTurn
    ),
    hardwareInputReliefStartTurn: gs?.hardwareInputReliefStartTurn ?? null,
  };

  return {
    strategyRecipe,
    preset: gs?.preset ?? DEFAULT_SEED_PRESET,
    campaignPriceLevel,
    nationalGdpPerCapita: Object.fromEntries(nationalGdpIndex),
    eurozoneEnabled: euroState.eurozoneEnabled,
    euroMemberCurrencies: euroMemberCurrencies(euroState),
    euroMonetaryUnion: gs?.euroMonetaryUnion,
    euroAdoptionEligibleCountries,
    europeanTreatyOptions,
    currentYear: gs?.currentYear ?? null,
    currentEraId: gs?.currentEraId ?? null,
    startingYear: gs?.startingYear ?? null,
    incomeBandIndexByCountry: gs?.incomeBandIndexByCountry ?? null,
    incomeStartVintages: gs?.incomeStartVintages ?? null,
    resetV2Countries,
    resetSystemVersions,
    startingPartiesMode: gs?.startingPartiesMode ?? "default",
    foundingRound: foundingRound(gs),
    regionMode: gs?.regionMode === "rp" ? "rp" : "full",
  };
}

/**
 * Shared 30s TTL cache for world flags keyed by database name.
 * Skips caching for mock DBs that omit a non-empty `databaseName`.
 */
export async function getCachedWorldFlags(db: Db): Promise<WorldFlagsPayload> {
  const dbName = getCacheDbName(db);
  const now = Date.now();
  if (dbName) {
    const cached = worldFlagsCache.get(dbName);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
  }

  const value = await loadWorldFlags(db);
  if (dbName) {
    worldFlagsCache.set(dbName, {
      value,
      expiresAt: now + WORLD_FLAGS_CACHE_TTL_MS,
    });
  }
  return value;
}
