import { backgroundOfferId } from "@/lib/market/producerMarket/backgroundTradeRules";
import { fundedBuyerKind } from "@/lib/market/producerMarket/fundedBuyerDemandRules";
import {
  forEachProducerTradeFlowIndexed,
  type ProducerTradeReceipt,
} from "@/lib/market/producerMarket/producerQuotes";
import type { StoreSales } from "@/lib/market/producerMarket/storeSalesRules";
import { STORE_GOODS, type GoodMap, type StoreGood } from "./types";

export interface PreviewDeliveries {
  storeUnitsByOffer: Map<string, number>;
  directUnits: GoodMap<number>;
}

/** Background countries post world offers without a corporate site. This
 * index identifies them only. Quantities must come from paid store fills. */
export function backgroundStoreOffers(
  receipt: ProducerTradeReceipt
): ReadonlyMap<string, StoreGood> {
  const goods = new Map<string, StoreGood>();
  for (const offer of receipt.offers) {
    if (offer.book !== "world" || !offer.countryId) continue;
    const good = STORE_GOODS.find((g) => g === offer.commodity);
    if (
      good &&
      offer.id === backgroundOfferId(offer.countryId, good) &&
      fundedBuyerKind(offer.accountId) === "backgroundEconomy"
    )
      goods.set(offer.id, good);
  }
  return goods;
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-7 + Math.abs(b) * 1e-9;

/**
 * Bound the counterfactual preview to paid deliveries in the destination market.
 * The funded model splits wholesale spend across stores by capacity, so there is
 * no supplier-to-store inventory transfer here. Never post another payment.
 */
export function traceStoreDeliveries(
  receipt: ProducerTradeReceipt,
  sales: StoreSales,
  stateCountryByStateId: ReadonlyMap<string, string>
): Map<string, PreviewDeliveries> | undefined {
  const { channels } = sales;
  const destinations = new Map<string, PreviewDeliveries>();
  const lanes = new Map<
    string,
    { destination: PreviewDeliveries; units: number; value: number; booked: number }
  >();
  for (const ch of channels) {
    const good = STORE_GOODS.find((g) => g === ch.commodity);
    if (!good) continue;
    const country = stateCountryByStateId.get(ch.stateId);
    if (!country) return undefined;
    const destination: PreviewDeliveries = destinations.get(country) ?? {
      storeUnitsByOffer: new Map(),
      directUnits: {},
    };
    destinations.set(country, destination);
    if (ch.directUnits > 0 && ch.directValue > 0)
      destination.directUnits[good] = (destination.directUnits[good] ?? 0) + ch.directUnits;
    lanes.set(ch.stateId + "|" + good, { destination, units: 0, value: 0, booked: 0 });
  }
  for (const store of sales.stores) {
    for (const [good, value] of Object.entries(store.wholesaleByCommodity)) {
      const lane = lanes.get(store.stateId + "|" + good);
      if (!lane) return undefined;
      lane.booked += value;
    }
  }
  const buyers = new Set<string>();
  const routes = receipt.orders.map((o) => {
    if (!o.storeRouted || !o.stateId) return undefined;
    buyers.add(o.accountId);
    return lanes.get(o.stateId + "|" + o.commodity);
  });
  if (buyers.size > 0)
    forEachProducerTradeFlowIndexed(
      receipt,
      (sale, offerIndex, orderIndex, units, _price, amount) => {
        const lane = routes[orderIndex];
        if (!lane || !sale || !(amount > 0) || !(units > 0)) return;
        const offer = receipt.offers[offerIndex];
        if (offer.accountId === receipt.orders[orderIndex].accountId) return;
        lane.units += units;
        lane.value += amount;
        const delivered = lane.destination.storeUnitsByOffer;
        delivered.set(offer.id, (delivered.get(offer.id) ?? 0) + units);
      },
      undefined,
      buyers
    );
  for (const ch of channels) {
    const lane = lanes.get(ch.stateId + "|" + ch.commodity);
    if (
      lane &&
      (!close(lane.booked, ch.storeValue) ||
        !close(lane.units, ch.storeUnits) ||
        !close(lane.value, ch.storeValue))
    )
      return undefined;
  }
  return destinations;
}
