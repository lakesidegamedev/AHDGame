import {
  COMMODITY_TYPES,
  EXTRACTABLE_RESOURCES,
  type CommodityType,
  type ExtractableResource,
} from "@/lib/constants/commodities";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CorporateSector } from "@/lib/db/types";
import type { AutomationPolicy } from "@/lib/automationPolicy/rules";
import { retainedLabourFactor } from "@/lib/automationPolicy/rules";
import { lawAdjustedLabourFactor } from "@/lib/automationPolicy/policies";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { resolveAutomationRetentionPp, resolveCriticalMineralRecoveryPp } from "./lawLeverLookups";
import { createSectorAutomationResolver } from "./sectorTurn/turnCache";
import { remapProducerStockBooks } from "./producerSectorPlan";

/** Per-commodity rate scaling for one plant's recipe. */
export function scaledCommodityRates(
  rates: Partial<Record<CommodityType, number>>,
  factors: Record<string, number>,
  multiplier = 1
) {
  if (multiplier === 1 && !Object.keys(rates).some((commodity) => (factors[commodity] ?? 1) !== 1))
    return rates;
  const scaled: Partial<Record<CommodityType, number>> = {};
  for (const [commodity, rate] of Object.entries(rates))
    scaled[commodity as CommodityType] = rate! * (factors[commodity] ?? 1) * multiplier;
  return scaled;
}

export function cachedCommodityEntries(
  rates: Partial<Record<CommodityType, number>>,
  cache?: WeakMap<object, [string, number][]>
): [string, number][] {
  if (!cache) return Object.entries(rates);
  let entries = cache.get(rates);
  if (!entries) {
    entries = Object.entries(rates);
    cache.set(rates, entries);
  }
  return entries;
}

const COMMODITY_TYPE_SET: ReadonlySet<string> = new Set<string>(COMMODITY_TYPES);

/** The catalogue entry for a plant's recipe key, or a loud failure. */
export function producerCommodity(key: string): CommodityType {
  if (!COMMODITY_TYPE_SET.has(key)) throw new Error("Unrecognized producer commodity");
  return key as CommodityType;
}

/**
 * The commodities a plant's plan touches: both recipe legs plus anything it
 * still holds as sellable stock.
 */
export function producerRecipeCommodities(
  recipe: {
    supply: Partial<Record<CommodityType, number>>;
    demand: Partial<Record<CommodityType, number>>;
  },
  sector: Pick<CorporateSector, "producerInventory">
): Set<string> {
  const commodities = new Set<string>(Object.keys(recipe.supply));
  for (const commodity of Object.keys(recipe.demand)) commodities.add(commodity);
  for (const stock of sector.producerInventory?.outputStock ?? [])
    if (stock.units > 0) commodities.add(stock.commodity);
  return commodities;
}

/** Maps federal budget countryIds to explicit currency codes (no static fallback). */
export function buildBudgetCurrencyByCountry(
  budgets?: ReadonlyArray<{ countryId?: unknown; currencyCode?: unknown }>
): Map<string, CurrencyCode> {
  const map = new Map<string, CurrencyCode>();
  for (const b of budgets ?? []) {
    if (b.countryId && b.currencyCode) {
      map.set(String(b.countryId), b.currencyCode as CurrencyCode);
    }
  }
  return map;
}

/** Remap carried country-book stock onto the plant's own state book before preparation. */
export function withStateBooks(sector: CorporateSector): CorporateSector {
  const inv = sector.producerInventory;
  if (!inv?.outputStock.some((r) => r.book.startsWith("country:"))) return sector;
  return {
    ...sector,
    producerInventory: {
      ...inv,
      outputStock: remapProducerStockBooks(inv.outputStock, (book) =>
        book.startsWith("country:") ? `state:${sector.stateId}` : book
      ),
    },
  };
}

type LawLeversMap = ReadonlyMap<string, Partial<LawLevers>> | undefined;

export function producerAutomationResolver(
  policyByCountry?: ReadonlyMap<string, AutomationPolicy>,
  lawLeversByCountry?: LawLeversMap,
  lawLeversByState?: LawLeversMap
) {
  return policyByCountry || lawLeversByCountry || lawLeversByState
    ? createSectorAutomationResolver(policyByCountry, lawLeversByCountry, lawLeversByState)
    : undefined;
}

export function producerLawRecoveryPp(
  lookups: { lawLeversByCountry?: LawLeversMap; lawLeversByState?: LawLeversMap },
  countryId: string,
  stateId: string
): number {
  return resolveCriticalMineralRecoveryPp(
    lookups.lawLeversByCountry?.get(countryId),
    lookups.lawLeversByState?.get(stateId)
  );
}

export function producerAutomationLabourFactor(
  crewFactor: number,
  automation: { crewRetention: number } | undefined,
  lookups: {
    automationPolicyByCountry?: ReadonlyMap<string, AutomationPolicy>;
    lawLeversByCountry?: LawLeversMap;
    lawLeversByState?: LawLeversMap;
  },
  countryId: string,
  stateId: string
): number {
  if (automation) return retainedLabourFactor(crewFactor, automation.crewRetention);
  const lawRetentionPp = resolveAutomationRetentionPp(
    lookups.lawLeversByCountry?.get(countryId),
    lookups.lawLeversByState?.get(stateId)
  );
  return lawAdjustedLabourFactor(
    crewFactor,
    lookups.automationPolicyByCountry,
    countryId,
    lawRetentionPp
  );
}

export function splitScratchOptionalArgs(
  third?: ReadonlyMap<string, CurrencyCode> | LawLeversMap,
  fourth?: LawLeversMap,
  fifth?: ReadonlyMap<string, CurrencyCode>
): {
  budgetCurrencyByCountry?: ReadonlyMap<string, CurrencyCode>;
  lawLeversByCountry?: LawLeversMap;
  lawLeversByState?: LawLeversMap;
} {
  if (fourth !== undefined) {
    return {
      lawLeversByCountry: third as LawLeversMap,
      lawLeversByState: fourth,
      budgetCurrencyByCountry: fifth,
    };
  }
  if (third !== undefined) {
    const first = third.values().next();
    if (!first.done && typeof first.value === "string") {
      return { budgetCurrencyByCountry: third as ReadonlyMap<string, CurrencyCode> };
    }
    return { lawLeversByCountry: third as LawLeversMap, budgetCurrencyByCountry: fifth };
  }
  return { budgetCurrencyByCountry: fifth };
}

export function resourceSupplySignature(
  supply: Partial<Record<CommodityType, number>>,
  resources: Partial<Record<ExtractableResource, number>>
): number {
  let signature = 0;
  for (let i = 0; i < EXTRACTABLE_RESOURCES.length; i++) {
    const resource = EXTRACTABLE_RESOURCES[i];
    if ((supply[resource] ?? 0) > 0 && (resources?.[resource] ?? 0) <= 0) signature |= 1 << i;
  }
  return signature;
}
