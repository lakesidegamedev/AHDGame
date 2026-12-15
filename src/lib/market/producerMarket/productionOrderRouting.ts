/**
 * Producer market fallback routes. Plants use base background supply, while final
 * buyers can also use extra supply: see createProductionOrderRouter.
 */
import type { ProducerOffer, PurchaseOrder } from "./rules";
import { wideEconomyFallbackOrder } from "./wideEconomyRules";
import { laneKeyOf } from "./laneKey";

type ProductionOrderRouting = {
  inputIds: ReadonlySet<string>;
  excludedBuyers: ReadonlySet<string>;
  landedGate: ((order: PurchaseOrder) => PurchaseOrder) | null;
  wideOffers: readonly ProducerOffer[];
  wideBoostOffers: readonly ProducerOffer[];
  wideExportTo: ReadonlySet<string>;
};

// Trial orders reuse routes because their ids and offer restrictions stay fixed.
export function createProductionOrderRouter({
  inputIds,
  excludedBuyers,
  landedGate,
  wideOffers,
  wideBoostOffers,
  wideExportTo,
}: ProductionOrderRouting): (orders: readonly PurchaseOrder[]) => PurchaseOrder[] {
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
  return (orders: readonly PurchaseOrder[]) => {
    const buyers: PurchaseOrder[] = [];
    const plants: PurchaseOrder[] = [];
    for (const order of orders) {
      if (inputIds.has(order.id)) {
        // Plant routes are materialized once in preparedSeedInputs. Only
        // the changing buyer orders need a cache across clearing trials.
        const eligible = (landedGate?.(order) ?? order).eligibleOfferIds;
        let current =
          eligible !== order.eligibleOfferIds ? { ...order, eligibleOfferIds: eligible } : order;
        if (excludedBuyers.has(current.accountId)) continue;
        if (hasWideFallback) {
          const fallback = routePlant(current).fallbackOfferIds;
          if (fallback && fallback !== current.fallbackOfferIds)
            current = { ...current, fallbackOfferIds: fallback };
        }
        (hasWideFallback ? plants : buyers).push(current);
      } else {
        let route = buyerRoutes.get(order.id);
        if (!route) {
          route = { gated: landedGate?.(order) ?? order };
          buyerRoutes.set(order.id, route);
        }
        const { gated } = route;
        const current =
          !landedGate ||
          (Object.is(gated.units, order.units) &&
            (order.maximumSpend === undefined ||
              Object.is(gated.maximumSpend, order.maximumSpend)) &&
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
          const fallback = routeBuyer(current);
          route.first = current;
          route.fallback =
            fallback.fallbackOfferIds && !fallback.fallbackCashOnly
              ? { ...fallback, fallbackCashOnly: true }
              : fallback;
        }
        buyers.push(
          current === route.first && route.fallback === route.first
            ? current
            : { ...route.fallback, ...current }
        );
      }
    }
    return buyers.concat(plants);
  };
}
