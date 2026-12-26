/**
 * Producer market fallback routes. Plants use base background supply, while final
 * buyers can also use extra supply: see createProductionOrderRouter.
 */
import type { ProducerOffer, PurchaseOrder } from "./rules";
import { wideEconomyFallbackOrder } from "./wideEconomyRules";
import { laneKeyOf } from "./laneKey";

type ProductionOrderRouting = {
  excludedBuyers: ReadonlySet<string>;
  landedGate: ((order: PurchaseOrder) => PurchaseOrder) | null;
  wideOffers: readonly ProducerOffer[];
  wideBoostOffers: readonly ProducerOffer[];
  wideExportTo: ReadonlySet<string>;
};

// Trial orders reuse routes because their ids and offer restrictions stay fixed.
export function createProductionOrderRouter({
  excludedBuyers,
  landedGate,
  wideOffers,
  wideBoostOffers,
  wideExportTo,
}: ProductionOrderRouting) {
  const hasWideFallback = wideOffers.length + wideBoostOffers.length > 0;
  const routeBuyer = wideEconomyFallbackOrder(
    [...wideOffers, ...wideBoostOffers],
    laneKeyOf,
    wideExportTo
  );
  const routePlant = wideEconomyFallbackOrder(wideOffers, laneKeyOf);
  const buyerRoutes = new Map<
    string,
    {
      gated: PurchaseOrder;
      first?: PurchaseOrder;
      fallback?: PurchaseOrder;
    }
  >();
  const plantInputs = (orders: readonly PurchaseOrder[]) => {
    const plants: PurchaseOrder[] = [];
    for (const order of orders) {
      // Plant routes are materialized once in preparedSeedInputs. Only
      // the changing buyer orders need a cache across clearing trials.
      const current = landedGate?.(order) ?? order;
      if (excludedBuyers.has(current.accountId)) continue;
      plants.push(hasWideFallback ? routePlant(current) : current);
    }
    return plants;
  };
  const finalBuyers = (orders: readonly PurchaseOrder[]) => {
    const buyers: PurchaseOrder[] = [];
    for (const order of orders) {
      let route = buyerRoutes.get(order.id);
      if (!route) {
        route = { gated: landedGate?.(order) ?? order };
        buyerRoutes.set(order.id, route);
      }
      const { gated } = route;
      const current =
        !landedGate ||
        (Object.is(gated.units, order.units) &&
          (order.maximumSpend === undefined || Object.is(gated.maximumSpend, order.maximumSpend)) &&
          (!order.spendGroup || gated.spendGroup === order.spendGroup))
          ? landedGate
            ? gated
            : order
          : {
              ...gated,
              units: order.units,
              ...(order.maximumSpend !== undefined ? { maximumSpend: order.maximumSpend } : {}),
              ...(order.spendGroup ? { spendGroup: order.spendGroup } : {}),
            };
      if (excludedBuyers.has(current.accountId)) continue;
      if (!hasWideFallback) {
        buyers.push(current);
        continue;
      }
      if (!route.fallback) {
        let fallback = routeBuyer(current);
        route.first = current;
        if (fallback.fallbackOfferIds && !fallback.fallbackCashOnly) {
          if (fallback !== current) fallback.fallbackCashOnly = true;
          else fallback = { ...fallback, fallbackCashOnly: true };
        }
        route.fallback = fallback;
      }
      buyers.push(current === route.first ? route.fallback : { ...route.fallback, ...current });
    }
    return buyers;
  };
  return { plantInputs, finalBuyers };
}
