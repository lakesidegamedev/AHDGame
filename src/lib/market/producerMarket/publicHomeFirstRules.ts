/**
 * Public buyers clear their own country's sellers first.
 *
 * Settlement takes orders of equal priority in id order, and a public order's
 * id embeds its country code. On a scarce world book that is an alphabetical
 * queue: on live turn 663 the AT to JP governments bought 1,355 units of
 * ordnance a turn, most of it from United States plants, before the US order
 * (2,573 units, limit 19,222 against asks of 1,353 to 2,029) came up, and the
 * US order got none. With gameConfig.producerPublicHomeFirstStage on, a public
 * world-book order is flagged so settleProducerMarket clears its own country's
 * sellers before the ordinary pass. Plain data in, plain data out.
 */
import type { ProducerOffer, PurchaseOrder } from "./rules";
import { HOUSEHOLD_CONSUMER_BASKET } from "./householdRules";

/** Commodities households actively purchase alongside public buyers. */
export const HOUSEHOLD_SHARED_COMMODITIES: ReadonlySet<string> = new Set(
  Object.keys(HOUSEHOLD_CONSUMER_BASKET)
);

/** gameConfig.producerPublicHomeFirstStage: >= 1 lets public buyers buy at home first. */
export function publicHomeFirstOn(stage: number | null | undefined): boolean {
  return (stage ?? 0) >= 1;
}

/**
 * Flag every world-book order that names its country, optionally skipping
 * commodities shared with households so public buyers do not drain domestic
 * consumer supply before household fair-share clearing.
 */
export function markHomeCountryFirst<T extends PurchaseOrder>(
  orders: T[],
  excludeCommodities?: ReadonlySet<string>
): T[] {
  for (const order of orders) {
    if (order.book === "world" && order.countryId && !excludeCommodities?.has(order.commodity)) {
      order.homeCountryFirst = true;
    }
  }
  return orders;
}

/**
 * Flag world-book factory input orders for home-country-first clearing ONLY
 * when their country's domestic sellers are price-competitive (cheapest
 * domestic offer <= volume-weighted average world offer price). Keeps foreign
 * buyers from draining a country's cheap domestic surplus in id order even
 * when one third country offers slightly lower, while preserving landed-cost
 * tariff competition whenever imports are cheaper than domestic supply.
 */
export function markCompetitiveHomeCountryFirst<T extends PurchaseOrder>(
  orders: T[],
  offers: readonly ProducerOffer[]
): T[] {
  const globalTotals = new Map<string, { value: number; units: number }>();
  const minByCountry = new Map<string, number>();
  for (const offer of offers) {
    if (offer.book !== "world" || !(offer.units > 0) || !offer.countryId) continue;
    const tot = globalTotals.get(offer.commodity) ?? { value: 0, units: 0 };
    tot.value += offer.unitPrice * offer.units;
    tot.units += offer.units;
    globalTotals.set(offer.commodity, tot);
    const key = `${offer.commodity}|${offer.countryId}`;
    const prevCountry = minByCountry.get(key);
    if (prevCountry == null || offer.unitPrice < prevCountry)
      minByCountry.set(key, offer.unitPrice);
  }
  for (const order of orders) {
    if (order.book !== "world" || !order.countryId || order.supplierOfferId) continue;
    const tot = globalTotals.get(order.commodity);
    const homeMin = minByCountry.get(`${order.commodity}|${order.countryId}`);
    if (tot && tot.units > 0 && homeMin != null) {
      const avgGlobal = tot.value / tot.units;
      if (homeMin <= avgGlobal * 1.0001) {
        order.homeCountryFirst = true;
      }
    }
  }
  return orders;
}
