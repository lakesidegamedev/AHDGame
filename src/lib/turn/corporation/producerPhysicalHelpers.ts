import { COMMODITY_TYPES, type CommodityType } from "@/lib/constants/commodities";
import type { CorporateSector } from "@/lib/db/types";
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
