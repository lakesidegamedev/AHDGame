import { eraScaledBasePrices, type CommodityType } from "@/lib/constants/commodities";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import {
  getEffectiveStrategyRates,
  type EffectiveStrategyRates,
} from "@/lib/constants/sectorStrategies";
import type { CorporateSector } from "@/lib/db/types";
import { computePriceRealization } from "@/lib/market/priceRealization";
import type { SectorTurnEnv } from "../sectorTurnTypes";
import { createSectorTechEffectsResolver } from "./sectorTechEffects";

interface StrategyMarketData {
  rates: EffectiveStrategyRates;
  priceRealization: number;
  mixWeights?: ReadonlyMap<CommodityType, number>;
}

const turnCaches = new WeakMap<SectorTurnEnv, ReturnType<typeof createTurnCache>>();

function createTurnCache(env: SectorTurnEnv) {
  const { lookups, market, turn } = env;
  const basePrices = eraScaledBasePrices(lookups.eraUnitScale);
  const strategies = new Map<string, Map<string, StrategyMarketData>>();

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

  const countries = new Map<CountryId, ReturnType<typeof resolveCountry>>();
  function countryFor(country: CountryId) {
    let data = countries.get(country);
    if (!data) {
      data = resolveCountry(country);
      countries.set(country, data);
    }
    return data;
  }

  return {
    basePrices,
    strategyFor,
    countryFor,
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
