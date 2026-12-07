import {
  accumulateWageIndex,
  clampWageLevel,
  makeWageIndexAccumulator,
} from "@/lib/labour/laborCost";
import { accumulateLabourDemand } from "@/lib/labour/labourMarket";
import { displacedWorkers } from "@/lib/societyPressures/rules/automation";
import { computePriceRealization } from "@/lib/market/priceRealization";
import { unitYieldForSupply } from "@/lib/constants/capacityEconomy";
import type { CommodityType } from "@/lib/constants/commodities";
import type { AggregatedTechEffects } from "@/lib/constants/techTree";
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
import { resolveSectorLabourProductionEffects } from "./sectorLabour";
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
  const countries = turnCacheEntry(cache, stateId, () => new Map());
  const types = turnCacheEntry(countries, countryId, () => new Map());
  return turnCacheEntry(types, sectorType, () => new Map());
}

type SharedCacheInputs = Pick<
  SectorTurnEnv,
  "lookups" | "currentTurn" | "currentYear" | "techTreesEnabled" | "labour"
> & { plantsEnabled: boolean };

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
  "stateMetricMarginFor" | "managementOverheadFor" | "exportPremiumFor"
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
  const metrics: StateMargins = new Map();
  const metricTotals: StateMargins = new Map();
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

  const cache = {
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
      const effects = resolveTech(corp, sector);
      techBySector.set(sector, { corp, effects });
      return effects;
    },
    labourProductionFor(sector: CorporateSector, countryId: string) {
      const cached = productionBySector.get(sector);
      if (cached?.countryId === countryId) return cached.effects;
      const effects = resolveSectorLabourProductionEffects(
        labour,
        sector,
        lookups.labourTightnessByState.get(sector.stateId),
        lookups.labourDemandWageIndexByState?.get(sector.stateId),
        countryId
      );
      productionBySector.set(sector, { countryId, effects });
      return effects;
    },
    disasterPenaltyFor(sector: CorporateSector) {
      const types = turnCacheEntry(disasters, sector.stateId, () => new Map());
      const strategies = turnCacheEntry(types, sector.sectorType, () => new Map());
      return turnCacheEntry(strategies, sector.strategyId ?? null, () =>
        computeDisasterPenaltySplit(
          lookups.activeDisasterEffectsByState.get(sector.stateId) ?? [],
          { sectorType: sector.sectorType, strategyId: sector.strategyId ?? null },
          currentTurn,
          plantsEnabled
        )
      );
    },
    stateMetricMarginFor(stateId: string, facts: StateMetricMarginInput, skipBreakdown = false) {
      if (facts.transitionFromStrategyId)
        return computeStateMetricMarginTotals(facts, skipBreakdown);
      return turnCacheEntry(
        stateMarginCacheFor(
          skipBreakdown ? metricTotals : metrics,
          stateId,
          facts.countryId ?? "",
          facts.sectorType
        ),
        facts.strategyId ?? "standard",
        () => computeStateMetricMarginTotals(facts, skipBreakdown)
      );
    },
    stateMetricTotalsFor(
      sector: CorporateSector,
      countryId: string,
      facts: () => StateMetricMarginInput
    ) {
      if (sector.transitionFromStrategyId) return computeStateMetricMarginTotals(facts(), true);
      return turnCacheEntry(
        stateMarginCacheFor(metricTotals, sector.stateId, countryId, sector.sectorType),
        sector.strategyId ?? "standard",
        () => computeStateMetricMarginTotals(facts(), true)
      );
    },
    marginInputsFor(turnCache: TurnCache): MarginInputs {
      let inputs = marginsByTurnCache.get(turnCache);
      if (!inputs) {
        inputs = {
          managementOverheadFor: turnCache.managementOverheadFor,
          exportPremiumFor: turnCache.exportPremiumFor,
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
      const resolve = () =>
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
      if (
        turn !== currentTurn ||
        (sector.transitionFromStrategyId &&
          sector.transitionStartTurn != null &&
          turn - sector.transitionStartTurn < STRATEGY_TRANSITION_TURNS)
      )
        return resolve();
      const tables = advertisingInput ? advertisingStrategies : strategies;
      let byStrategy = tables.get(sector.sectorType);
      if (!byStrategy) tables.set(sector.sectorType, (byStrategy = new Map()));
      let rates = byStrategy.get(strategyId);
      if (!rates) byStrategy.set(strategyId, (rates = resolve()));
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
  labourPerUnitFactor: number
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
  return { ...headcount, referenceDesiredWorkers: 0 };
}
