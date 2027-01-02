import { eraScaledBasePrices, type CommodityType } from "@/lib/constants/commodities";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import {
  getEffectiveStrategyRates,
  type EffectiveStrategyRates,
} from "@/lib/constants/sectorStrategies";
import { unitYieldForSupply } from "@/lib/constants/capacityEconomy";
import { stagedMarginTrimPp } from "@/lib/market/marketRecoveryStages";
import { getTariffBlendWeights, getDomesticTariffMalus } from "@/lib/tariffs/tariffEffects";
import type { CorporateSector } from "@/lib/db/types";
import { managementOverheadPpForCorp } from "../managementOverhead";
import { computePriceRealization } from "@/lib/market/priceRealization";
import type { SectorTurnEnv } from "../sectorTurnTypes";
import type { CorporationLookups } from "../types";
import { createSectorTechEffectsResolver } from "./sectorTechEffects";
import { computeDisasterPenaltySplit } from "@/lib/crises/disasterMarginPenalty";
import { computeStateMetricMarginTotals } from "@/lib/corporations/sectorMetricMarginProfiles";
import type { StateMetricMarginInput } from "@/lib/corporations/stateMetricMarginTypes";
import { computeExportPremium } from "@/lib/trade/exportPremium";
import { automationPolicyFor } from "@/lib/automationPolicy/policies";
import {
  automationCrewRetention,
  subsidisedWageMultiplier,
  type AutomationPolicy,
} from "@/lib/automationPolicy/rules";
import { productionProductivityMultiplier } from "@/lib/corporations/rules/productionProductivity";
import type { AggregatedTechEffects } from "@/lib/constants/techTree/effects";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { resolveAutomationRetentionPp } from "../lawLeverLookups";

interface StrategyMarketData {
  rates: EffectiveStrategyRates;
  priceRealization: number;
  plantsMixPriceYield: number;
  mixWeights?: ReadonlyMap<CommodityType, number>;
  outputMultiplierByTech?: WeakMap<AggregatedTechEffects, number>;
}

const turnCaches = new WeakMap<SectorTurnEnv, ReturnType<typeof createTurnCache>>();
const FUNDED_TARIFF_MARKET = {
  tariffs: [],
  weights: { globalWeight: 0, nationalWeight: 0, localWeight: 0 },
  domesticMalus: 0,
};
const NEUTRAL_AUTOMATION_MULTIPLIERS = { crewRetention: 0, wageCost: 1 };

export function createSectorAutomationResolver(
  policyByCountry: ReadonlyMap<string, AutomationPolicy> | undefined,
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>,
  lawLeversByState?: ReadonlyMap<string, Partial<LawLevers>>
) {
  const byKey = new Map<string, typeof NEUTRAL_AUTOMATION_MULTIPLIERS>();
  return (countryId: string, stateId?: string) => {
    if (!policyByCountry?.size && !lawLeversByCountry?.size && !lawLeversByState?.size) {
      return NEUTRAL_AUTOMATION_MULTIPLIERS;
    }
    const hasStateLevers = stateId != null && lawLeversByState?.has(stateId) === true;
    const key = hasStateLevers ? `${countryId}:${stateId}` : countryId;
    let multipliers = byKey.get(key);
    if (!multipliers) {
      const policy = automationPolicyFor(policyByCountry, countryId);
      const lawRetentionPp = resolveAutomationRetentionPp(
        lawLeversByCountry?.get(countryId),
        hasStateLevers ? lawLeversByState?.get(stateId!) : undefined
      );
      multipliers = {
        crewRetention: automationCrewRetention(policy, lawRetentionPp),
        wageCost: subsidisedWageMultiplier(policy.hiringSubsidy),
      };
      byKey.set(key, multipliers);
    }
    return multipliers;
  };
}

function createTurnCache(env: SectorTurnEnv) {
  const { lookups, market, turn } = env;
  const basePrices = eraScaledBasePrices(lookups.eraUnitScale);
  const labourWithWages = { ...env.labour, wagesEnabled: true };
  const strategies = new Map<string, Map<string, StrategyMarketData>>();
  const tariffByCountry = new Map<CountryId, CorporationLookups["allTariffs"]>();
  const tariffByMarket = new Map<string, ReturnType<typeof resolveTariffMarket>>();
  const nationalSubsidies = new Map<CountryId, CorporationLookups["activeSubsidies"]>();
  const stateSubsidies = new Map<string, CorporationLookups["activeSubsidies"]>();
  const subsidiesByMarket = new Map<string, CorporationLookups["activeSubsidies"]>();
  const disasterPenalties = new Map<string, ReturnType<typeof computeDisasterPenaltySplit>>();
  const stateMetricMargins = new Map<string, ReturnType<typeof computeStateMetricMarginTotals>>();
  const exportPremiumsByTech = new WeakMap<AggregatedTechEffects, Map<string, number>>();
  const managementOverheadByCorp = new Map<string, number>();
  for (const subsidy of lookups.activeSubsidies) {
    if (subsidy.scope === "state") {
      const stateId = subsidy.stateId;
      if (!stateId) continue;
      const list = stateSubsidies.get(stateId) ?? [];
      list.push(subsidy);
      stateSubsidies.set(stateId, list);
    } else {
      const list = nationalSubsidies.get(subsidy.countryId) ?? [];
      list.push(subsidy);
      nationalSubsidies.set(subsidy.countryId, list);
    }
  }
  for (const tariff of lookups.allTariffs) {
    const list = tariffByCountry.get(tariff.countryId);
    if (list) list.push(tariff);
    else tariffByCountry.set(tariff.countryId, [tariff]);
  }

  function resolveTariffMarket(country: CountryId, sectorType: CorporateSector["sectorType"]) {
    const tariffs = tariffByCountry.get(country) ?? [];
    return {
      tariffs,
      weights: getTariffBlendWeights(
        tariffs,
        country,
        sectorType,
        lookups.sectorPresenceKeys,
        lookups.ftaCoverage
      ),
      domesticMalus: getDomesticTariffMalus(
        tariffs,
        country,
        sectorType,
        country,
        lookups.ftaCoverage
      ),
    };
  }

  function tariffMarketFor(country: CountryId, sectorType: CorporateSector["sectorType"]) {
    const key = `${country}:${sectorType}`;
    let data = tariffByMarket.get(key);
    if (!data) {
      data = resolveTariffMarket(country, sectorType);
      tariffByMarket.set(key, data);
    }
    return data;
  }

  function fundedTariffMarketFor(country: CountryId, sectorType: CorporateSector["sectorType"]) {
    return lookups.fundedTariffs ? FUNDED_TARIFF_MARKET : tariffMarketFor(country, sectorType);
  }

  function subsidiesFor(country: CountryId, stateId: string) {
    const key = `${country}:${stateId}`;
    let subsidies = subsidiesByMarket.get(key);
    if (!subsidies) {
      subsidies = [
        ...(nationalSubsidies.get(country) ?? []),
        ...(stateSubsidies.get(stateId) ?? []),
      ];
      subsidiesByMarket.set(key, subsidies);
    }
    return subsidies;
  }

  function managementOverheadFor(corp: Parameters<typeof managementOverheadPpForCorp>[0]) {
    const id = corp._id.toString();
    let overhead = managementOverheadByCorp.get(id);
    if (overhead === undefined) {
      overhead = managementOverheadPpForCorp(corp, lookups);
      managementOverheadByCorp.set(id, overhead);
    }
    return overhead;
  }

  function resolveStrategy(sector: CorporateSector, strategyId: string): StrategyMarketData {
    const rates = getEffectiveStrategyRates(
      sector.sectorType,
      strategyId,
      sector.transitionFromStrategyId,
      sector.transitionStartTurn,
      turn ?? 0,
      lookups.preset,
      lookups.hardwareInputReliefStartTurn
    );
    return {
      rates,
      plantsMixPriceYield: market.plantsEnabled
        ? unitYieldForSupply(rates.supply ?? {}, lookups.eraUnitScale)
        : 0,
      priceRealization:
        market.realizationEnabled && !market.clearingEnabled
          ? computePriceRealization(rates.supply, lookups.priceRatioByCommodity)
          : 1,
    };
  }

  function strategyFor(sector: CorporateSector): StrategyMarketData {
    const strategyId = sector.strategyId ?? "standard";
    if (sector.transitionFromStrategyId && sector.transitionStartTurn != null) {
      return resolveStrategy(sector, strategyId);
    }
    let byId = strategies.get(sector.sectorType);
    if (!byId) {
      byId = new Map();
      strategies.set(sector.sectorType, byId);
    }
    let strategy = byId.get(strategyId);
    if (!strategy) {
      strategy = resolveStrategy(sector, strategyId);
      byId.set(strategyId, strategy);
    }
    return strategy;
  }

  function plantOutputMultiplierFor(
    sector: CorporateSector,
    strategy: StrategyMarketData,
    tech: AggregatedTechEffects
  ) {
    const cache = strategy.rates.isTransitioning
      ? undefined
      : (strategy.outputMultiplierByTech ??= new WeakMap());
    let multiplier = cache?.get(tech);
    if (multiplier === undefined) {
      multiplier = productionProductivityMultiplier({
        sector,
        supply: strategy.rates.supply,
        outputRateMult: tech.outputRateMult,
        currentTurn: env.currentTurn,
        preset: lookups.preset,
      });
      cache?.set(tech, multiplier);
    }
    return multiplier;
  }

  function resolveCountry(country: CountryId) {
    return {
      wideBalances: lookups.countryClearingBooks?.get(country) ?? lookups.globalCommodityBalances,
      foreignDemand: lookups.countryClearingBooks?.has(country)
        ? lookups.unmetForeignDemandByCountry?.get(country)
        : undefined,
      priceRatios: lookups.reachablePriceRatioByCountry?.get(country),
      primeRate:
        lookups.primeRateByCountry.get(country) ??
        getCountryConfig(country).centralBank.defaultPrimeRate,
    };
  }

  function disasterPenaltyFor(sector: CorporateSector) {
    const key = `${sector.stateId}|${sector.sectorType}|${sector.strategyId ?? ""}`;
    let penalty = disasterPenalties.get(key);
    if (!penalty) {
      penalty = computeDisasterPenaltySplit(
        lookups.activeDisasterEffectsByState.get(sector.stateId) ?? [],
        { sectorType: sector.sectorType, strategyId: sector.strategyId ?? null },
        env.currentTurn,
        market.plantsEnabled
      );
      disasterPenalties.set(key, penalty);
    }
    return penalty;
  }

  const countries = new Map<CountryId, ReturnType<typeof resolveCountry>>();
  function countryFor(country: CountryId) {
    let data = countries.get(country);
    if (!data) {
      data = resolveCountry(country);
      countries.set(country, data);
    }
    return data;
  }

  function stateMetricMarginFor(
    stateId: string,
    sectorType: CorporateSector["sectorType"],
    input: StateMetricMarginInput
  ) {
    if (input.transitionFromStrategyId) {
      return computeStateMetricMarginTotals(input);
    }
    const key = `${stateId}|${input.countryId ?? ""}|${sectorType}|${input.strategyId ?? "standard"}`;
    let result = stateMetricMargins.get(key);
    if (!result) {
      result = computeStateMetricMarginTotals(input);
      stateMetricMargins.set(key, result);
    }
    return result;
  }

  function exportPremiumFor(
    country: CountryId,
    sector: Pick<CorporateSector, "sectorType" | "strategyId" | "stateId">,
    tech: AggregatedTechEffects,
    transitioning: boolean,
    supply: () => Partial<Record<CommodityType, number>>
  ) {
    const intensity = lookups.exportIntensityByCountry.get(country);
    if (!intensity?.size) return 0;
    if (transitioning) return computeExportPremium(supply(), intensity);
    let premiums = exportPremiumsByTech.get(tech);
    if (!premiums) {
      premiums = new Map();
      exportPremiumsByTech.set(tech, premiums);
    }
    const state = sector.sectorType === "extraction" ? sector.stateId : "";
    const key = `${country}|${sector.sectorType}|${sector.strategyId ?? "standard"}|${state}`;
    let premium = premiums.get(key);
    if (premium === undefined) {
      premium = computeExportPremium(supply(), intensity);
      premiums.set(key, premium);
    }
    return premium;
  }

  return {
    basePrices,
    labourWithWages,
    strategyFor,
    countryFor,
    tariffMarketFor,
    fundedTariffMarketFor,
    subsidiesFor,
    managementOverheadFor,
    disasterPenaltyFor,
    stateMetricMarginFor,
    exportPremiumFor,
    automationFor: createSectorAutomationResolver(
      lookups.automationPolicyByCountry,
      lookups.lawLeversByCountry,
      lookups.lawLeversByState
    ),
    plantOutputMultiplierFor,
    marginLevelTrimPp: stagedMarginTrimPp(lookups.marginLevelTrimPp, market.marketRecoveryStage),
    techEffectsFor: createSectorTechEffectsResolver(env),
  };
}

export function getSectorTurnCache(env: SectorTurnEnv) {
  let cache = turnCaches.get(env);
  if (!cache) {
    cache = createTurnCache(env);
    turnCaches.set(env, cache);
  }
  return cache;
}
