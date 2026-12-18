import {
  accumulateWageIndex,
  clampWageLevel,
  makeWageIndexAccumulator,
} from "@/lib/labour/laborCost";
import { accumulateLabourDemand } from "@/lib/labour/labourMarket";
import { displacedWorkers } from "@/lib/societyPressures/rules/automation";
import { computeExportPremium } from "@/lib/trade/exportPremium";
import { computePriceRealization } from "@/lib/market/priceRealization";
import { unitYieldForSupply } from "@/lib/constants/capacityEconomy";
import {
  getExpropriationRiskMarginModifier,
  getStateSectorSpecializationMarginBonus,
} from "@/lib/constants/corporations";
import { corpAlignmentModifier } from "@/lib/economicModels/effects";
import { getSubsidyMarginModifier } from "@/lib/subsidies/subsidyEffects";
import type { CountryId } from "@/lib/constants/countries";
import type { CommodityType } from "@/lib/constants/commodities";
import type { AggregatedTechEffects } from "@/lib/constants/techTree/effects";
import type { getSectorTurnCache } from "./sectorTurn/turnCache";
import type { ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import {
  getEffectiveStrategyRates,
  STRATEGY_TRANSITION_TURNS,
} from "@/lib/constants/sectorStrategies";
import { computeDisasterPenaltySplit } from "@/lib/crises/disasterMarginPenalty";
import { computeStateMetricMarginTotals } from "@/lib/corporations/sectorMetricMarginProfiles";
import type { StateMetricMarginInput } from "@/lib/corporations/stateMetricMarginTypes";
import { createSectorTechEffectsResolver } from "./sectorTurn/sectorTechEffects";
import { createSectorPayrollRates, resolveSectorLabourProductionEffects } from "./sectorLabour";
import type { SectorTurnEnv } from "./sectorTurnTypes";

const ids = new WeakMap<ObjectId, string>();

/** BSON id strings stay valid across views of the same sector document. */
export function sectorIdHex(id: ObjectId): string {
  let hex = ids.get(id);
  if (hex === undefined) {
    hex = id.toHexString();
    ids.set(id, hex);
  }
  return hex;
}

export function turnCacheEntry<K, V>(
  cache: { get(key: K): V | undefined; set(key: K, value: V): unknown },
  key: K,
  create: () => V
): V {
  let value = cache.get(key);
  if (value === undefined) cache.set(key, (value = create()));
  return value;
}

type MetricResult = ReturnType<typeof computeStateMetricMarginTotals>;
type StateMargins = Map<string, Map<string, Map<string, Map<string, MetricResult>>>>;

export function stateMarginCacheFor(
  cache: StateMargins,
  stateId: string,
  countryId: string,
  sectorType: string
) {
  let countries = cache.get(stateId);
  if (!countries) cache.set(stateId, (countries = new Map()));
  let types = countries.get(countryId);
  if (!types) countries.set(countryId, (types = new Map()));
  let strategies = types.get(sectorType);
  if (!strategies) types.set(sectorType, (strategies = new Map()));
  return strategies;
}

export function createFundedRevenueLocation(
  lookups: SectorTurnEnv["lookups"],
  countryId: CountryId,
  stateId: string,
  sectorType: CorporateSector["sectorType"]
) {
  const subsidyByEligibility = new Map<number, Map<string, number>>();
  return {
    stateSpecialization: getStateSectorSpecializationMarginBonus(
      lookups.stateSectorSpecializationByState.get(stateId),
      sectorType
    ),
    economicModel: corpAlignmentModifier(
      lookups.economicModelByCountry?.get(countryId),
      sectorType
    ),
    expropriationRisk: getExpropriationRiskMarginModifier(
      lookups.investorConfidenceByCountry?.get(countryId) ?? null
    ),
    regionalCondition: lookups.regionalConditionMarginByState?.get(stateId) ?? 0,
    subsidyFor(
      subsidies: SectorTurnEnv["lookups"]["activeSubsidies"],
      headquartersState: string,
      corpCountry: CountryId,
      strategyId: string | undefined
    ) {
      if (!subsidies.length) return 0;
      const eligibility =
        Number(headquartersState === stateId) + 2 * Number(corpCountry === countryId);
      const byStrategy = turnCacheEntry(subsidyByEligibility, eligibility, () => new Map());
      return turnCacheEntry(byStrategy, strategyId ?? "standard", () =>
        getSubsidyMarginModifier(
          subsidies,
          headquartersState,
          sectorType,
          stateId,
          strategyId,
          countryId,
          corpCountry
        )
      );
    },
  };
}

export function fundedMacroMargins(lookups: SectorTurnEnv["lookups"], countryId: CountryId) {
  return {
    inflationMod: lookups.macroInflationByCountry.get(countryId) ?? 0,
    debtToGdpMod: lookups.macroDebtToGdpByCountry.get(countryId) ?? 0,
    deficitMod: lookups.macroDeficitByCountry.get(countryId) ?? 0,
  };
}

type SharedCacheInputs = Pick<
  SectorTurnEnv,
  "lookups" | "currentTurn" | "currentYear" | "techTreesEnabled" | "labour"
> & { plantsEnabled: boolean; supplierContracts?: ReadonlySet<string> };

interface LegacyStrategy {
  rates: ReturnType<typeof getEffectiveStrategyRates>;
  plantsMixPriceYield: number;
  priceRealization: number;
  mixWeights?: ReadonlyMap<CommodityType, number>;
  outputMultiplierByTech?: WeakMap<AggregatedTechEffects, number>;
}

type TurnCache = ReturnType<typeof getSectorTurnCache>;
type MarginInputs = Pick<
  TurnCache,
  "stateMetricMarginFor" | "managementOverheadFor" | "exportPremiumFor" | "subsidiesFor"
>;

export type SectorTurnSharedCache = ReturnType<typeof createSectorTurnSharedCache>;

const byLookups = new WeakMap<SharedCacheInputs["lookups"], SectorTurnSharedCache>();

/** Both funded passes receive the same lookup snapshot. */
export function createSectorTurnSharedCache(input: SharedCacheInputs) {
  const { lookups, currentTurn, labour, plantsEnabled } = input;
  const resolveTech = createSectorTechEffectsResolver(input);
  const techBySector = new WeakMap<
    CorporateSector,
    { corp: Corporation; effects: ReturnType<typeof resolveTech> }
  >();
  const productionBySector = new WeakMap<
    CorporateSector,
    { countryId: string; effects: ReturnType<typeof resolveSectorLabourProductionEffects> }
  >();
  const disasters = new Map<
    string,
    Map<string, Map<string | null, ReturnType<typeof computeDisasterPenaltySplit>>>
  >();
  const revenueLocations = new Map<
    CountryId,
    Map<string, Map<CorporateSector["sectorType"], ReturnType<typeof createFundedRevenueLocation>>>
  >();
  const metrics: StateMargins = new Map();
  const metricTotals: StateMargins = new Map();
  const noDisaster = Object.freeze({ marginPenalty: 0, productionPenalty: 0 });
  const strategies = new Map<string, Map<string, ReturnType<typeof getEffectiveStrategyRates>>>();
  const advertisingStrategies = new Map<
    string,
    Map<string, ReturnType<typeof getEffectiveStrategyRates>>
  >();

  const legacyStrategiesByMarket = new WeakMap<
    SectorTurnEnv["market"],
    WeakMap<LegacyStrategy["rates"], LegacyStrategy>
  >();
  const marginsByTurnCache = new WeakMap<TurnCache, MarginInputs>();
  const marketsByCountry = new Map<
    CountryId,
    Map<string, SectorTurnEnv["lookups"]["activeSubsidies"]>
  >();
  const exportsByTech = new WeakMap<AggregatedTechEffects, Map<string, number>>();
  const overheadByCorp = new WeakMap<object, number>();
  const macroMargins = new Map<CountryId, ReturnType<typeof fundedMacroMargins>>();

  const resolveStrategyRates = (
    sector: CorporateSector,
    strategyId: string,
    turn: number,
    advertisingInput: boolean
  ) =>
    getEffectiveStrategyRates(
      sector.sectorType,
      strategyId,
      sector.transitionFromStrategyId,
      sector.transitionStartTurn,
      turn,
      lookups.preset,
      lookups.hardwareInputReliefStartTurn,
      { advertisingInput }
    );

  const cache = {
    payrollRates: createSectorPayrollRates(labour, currentTurn, input.currentYear),
    hasSupplierContracts: (corpId: string) => input.supplierContracts?.has(corpId),
    matches: (
      env: Pick<SharedCacheInputs, "currentTurn" | "currentYear" | "techTreesEnabled" | "labour">
    ) =>
      currentTurn === env.currentTurn &&
      input.currentYear === env.currentYear &&
      input.techTreesEnabled === env.techTreesEnabled &&
      labour === env.labour,
    techEffectsFor(corp: Corporation, sector: CorporateSector) {
      const cached = techBySector.get(sector);
      if (cached?.corp === corp) return cached.effects;
      // The resolver already caches company research and location-specific
      // adjustments. Keep just the sector reference for the accounting pass.
      const effects = resolveTech(corp, sector);
      techBySector.set(sector, { corp, effects });
      return effects;
    },
    labourProductionFor(sector: CorporateSector, countryId: string, sectorId: string) {
      const cached = productionBySector.get(sector);
      if (cached?.countryId === countryId) return cached.effects;
      const effects = resolveSectorLabourProductionEffects(
        labour,
        sector,
        lookups.labourTightnessByState.get(sector.stateId),
        lookups.labourDemandWageIndexByState?.get(sector.stateId),
        countryId,
        sectorId
      );
      productionBySector.set(sector, { countryId, effects });
      return effects;
    },
    disasterPenaltyFor(sector: CorporateSector) {
      const active = lookups.activeDisasterEffectsByState.get(sector.stateId);
      if (!active?.length) return noDisaster;
      let types = disasters.get(sector.stateId);
      if (types === undefined) disasters.set(sector.stateId, (types = new Map()));
      let byStrategy = types.get(sector.sectorType);
      if (byStrategy === undefined) types.set(sector.sectorType, (byStrategy = new Map()));
      const key = sector.strategyId ?? null;
      let penalty = byStrategy.get(key);
      if (penalty === undefined) {
        penalty = computeDisasterPenaltySplit(
          active,
          { sectorType: sector.sectorType, strategyId: key },
          currentTurn,
          plantsEnabled
        );
        byStrategy.set(key, penalty);
      }
      return penalty;
    },
    fundedRevenueLocationFor(
      countryId: CountryId,
      stateId: string,
      sectorType: CorporateSector["sectorType"]
    ) {
      let byState = revenueLocations.get(countryId);
      if (byState === undefined) revenueLocations.set(countryId, (byState = new Map()));
      let byType = byState.get(stateId);
      if (byType === undefined) byState.set(stateId, (byType = new Map()));
      let location = byType.get(sectorType);
      if (location === undefined) {
        location = createFundedRevenueLocation(lookups, countryId, stateId, sectorType);
        byType.set(sectorType, location);
      }
      return location;
    },
    fundedMacroMarginsFor(countryId: CountryId) {
      let margins = macroMargins.get(countryId);
      if (margins === undefined) {
        margins = fundedMacroMargins(lookups, countryId);
        macroMargins.set(countryId, margins);
      }
      return margins;
    },
    stateMetricMarginFor(stateId: string, facts: StateMetricMarginInput, skipBreakdown = false) {
      if (facts.transitionFromStrategyId)
        return computeStateMetricMarginTotals(facts, skipBreakdown);
      const strategy = facts.strategyId ?? "standard";
      const country = facts.countryId ?? "";
      const table = stateMarginCacheFor(
        skipBreakdown ? metricTotals : metrics,
        stateId,
        country,
        facts.sectorType
      );
      let result = table.get(strategy);
      if (result === undefined) {
        result = computeStateMetricMarginTotals(facts, skipBreakdown);
        table.set(strategy, result);
      }
      return result;
    },
    stateMetricTotalsFor(
      sector: Pick<
        CorporateSector,
        "stateId" | "sectorType" | "strategyId" | "transitionFromStrategyId"
      >,
      countryId: string,
      facts: () => StateMetricMarginInput
    ) {
      if (sector.transitionFromStrategyId) return computeStateMetricMarginTotals(facts(), true);
      const strategies = stateMarginCacheFor(
        metricTotals,
        sector.stateId,
        countryId,
        sector.sectorType
      );
      const strategy = sector.strategyId ?? "standard";
      let total = strategies.get(strategy);
      if (!total) {
        total = computeStateMetricMarginTotals(facts(), true);
        strategies.set(strategy, total);
      }
      return total;
    },
    marginInputsFor(turnCache: TurnCache): MarginInputs {
      let inputs = marginsByTurnCache.get(turnCache);
      if (!inputs) {
        inputs = {
          managementOverheadFor: (corp) =>
            turnCacheEntry(overheadByCorp, corp, () => turnCache.managementOverheadFor(corp)),
          subsidiesFor: (countryId, stateId) => {
            const byState = turnCacheEntry(marketsByCountry, countryId, () => new Map());
            return turnCacheEntry(byState, stateId, () =>
              turnCache.subsidiesFor(countryId, stateId)
            );
          },
          exportPremiumFor: (countryId, sector, tech, transitioning, supply) => {
            const intensity = lookups.exportIntensityByCountry.get(countryId);
            if (!intensity?.size) return 0;
            if (transitioning) return computeExportPremium(supply(), intensity);
            const premiums = turnCacheEntry(exportsByTech, tech, () => new Map());
            const state = sector.sectorType === "extraction" ? sector.stateId : "";
            const key = `${countryId}|${sector.sectorType}|${sector.strategyId ?? "standard"}|${state}`;
            return turnCacheEntry(premiums, key, () => computeExportPremium(supply(), intensity));
          },
          stateMetricMarginFor: (stateId, _, facts) => this.stateMetricMarginFor(stateId, facts),
        };
        marginsByTurnCache.set(turnCache, inputs);
      }
      return inputs;
    },
    legacyStrategyFor(sector: CorporateSector, env: SectorTurnEnv): LegacyStrategy {
      const rates = this.strategyRatesFor(sector, env.turn ?? 0, false);
      let byRates = legacyStrategiesByMarket.get(env.market);
      if (!byRates) legacyStrategiesByMarket.set(env.market, (byRates = new WeakMap()));
      let strategy = byRates.get(rates);
      if (!strategy) {
        strategy = {
          rates,
          plantsMixPriceYield: env.market.plantsEnabled
            ? unitYieldForSupply(rates.supply ?? {}, lookups.eraUnitScale)
            : 0,
          priceRealization:
            env.market.realizationEnabled && !env.market.clearingEnabled
              ? computePriceRealization(rates.supply, lookups.priceRatioByCommodity)
              : 1,
        };
        byRates.set(rates, strategy);
      }
      return strategy;
    },
    strategyRatesFor(sector: CorporateSector, turn: number, advertisingInput: boolean) {
      const strategyId = sector.strategyId ?? "standard";
      const nonCacheable =
        turn !== currentTurn ||
        (sector.transitionFromStrategyId &&
          sector.transitionStartTurn != null &&
          turn - sector.transitionStartTurn < STRATEGY_TRANSITION_TURNS);
      if (nonCacheable) return resolveStrategyRates(sector, strategyId, turn, advertisingInput);
      const tables = advertisingInput ? advertisingStrategies : strategies;
      let byStrategy = tables.get(sector.sectorType);
      if (byStrategy === undefined) tables.set(sector.sectorType, (byStrategy = new Map()));
      let rates = byStrategy.get(strategyId);
      if (rates === undefined) {
        rates = resolveStrategyRates(sector, strategyId, turn, advertisingInput);
        byStrategy.set(strategyId, rates);
      }
      return rates;
    },
  };
  byLookups.set(lookups, cache);
  return cache;
}

export function getSectorTurnSharedCache(
  lookups: SharedCacheInputs["lookups"],
  env: Parameters<SectorTurnSharedCache["matches"]>[0]
) {
  const cache = byLookups.get(lookups);
  return cache?.matches(env) ? cache : undefined;
}

/** Record funded workforce telemetry when the payroll basis needs no reference crew. */
export function recordFundedHeadcount(
  env: SectorTurnEnv,
  sector: CorporateSector,
  headcount: { desiredWorkers: number; workers: number },
  labourPerUnitFactor: number,
  referenceDesiredWorkers: number
) {
  const { stateId } = sector;
  const { desiredWorkers } = headcount;
  accumulateLabourDemand(env.labourDemandByState, stateId, desiredWorkers);
  if (env.automationDisplacedByState) {
    accumulateLabourDemand(
      env.automationDisplacedByState,
      stateId,
      displacedWorkers(desiredWorkers, labourPerUnitFactor)
    );
  }
  if (env.labourDemandWageIndexByState) {
    let wage = env.labourDemandWageIndexByState.get(stateId);
    if (!wage) {
      wage = makeWageIndexAccumulator();
      env.labourDemandWageIndexByState.set(stateId, wage);
    }
    const wageLevel = (env.labour.wagesEnabled ? sector.wageLevel : 1) ?? 1;
    accumulateWageIndex(wage, desiredWorkers, clampWageLevel(wageLevel), 1);
  }
  return { desiredWorkers, workers: headcount.workers, referenceDesiredWorkers };
}
