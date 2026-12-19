/**
 * Cross-state delivery surcharge for non-freight domestic services
 * (healthcare, real estate, construction) on national country books.
 *
 * State-first clearing lets local buyers fill from their own state's providers
 * first. When residual demand spills across state lines (for example, a
 * mainland buyer filled by an island clinic), the seller pays a per-hop
 * delivery cost (using the canonical interstate hop graph and the 6-hop sea
 * leg fallback for disconnected states such as HI).
 */
import type { CountryId } from "@/lib/constants/countries";
import { SEA_FREIGHT_HOP_EQUIV, UNREACHABLE_HOP_EQUIV } from "@/lib/logistics/sourcingConstants";
import { stateHops } from "@/lib/logistics/stateDistance";
import { forEachProducerTradeFlowIndexed, type ProducerTradeReceipt } from "./producerQuotes";

/** Seller-side delivery cost per interstate hop as a share of cross-state revenue. */
export const DOMESTIC_SERVICE_CROSS_STATE_COST_PER_HOP = 0.04;

/** Upper bound on cross-state delivery cost as a share of cross-state revenue. */
export const DOMESTIC_SERVICE_CROSS_STATE_MAX_SHARE = 0.3;

/**
 * Island states whose adjacency-map links to the mainland are sea-border edges
 * rather than land borders. Cross-state service legs to or from these states
 * carry at least the canonical 6-hop sea-leg equivalent.
 */
const SEA_LEG_ONLY_STATES = new Set<string>(["HI"]);

/** Domestic services whose cross-state national-book sales carry a distance charge. */
export function isCrossStatePricedDomesticService(commodity: string): boolean {
  return (
    commodity === "healthcare_services" ||
    commodity === "real_estate_services" ||
    commodity === "construction_services"
  );
}

/** Extract the producer plan id from a JSON-tuple offer id (`["planId","output",...]`). */
export function producerIdFromOfferId(offerId: string): string | null {
  if (!offerId.startsWith('["')) return null;
  try {
    const parsed: unknown = JSON.parse(offerId);
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].length > 0) {
      return parsed[0];
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Fraction of cross-state sale revenue charged as delivery cost.
 * Same-state sales or missing state tags pay 0.
 * Disconnected states (such as HI to mainland US) use UNREACHABLE_HOP_EQUIV (6 hops -> 24%).
 */
export function crossStateDeliveryRate(
  countryId: string | undefined,
  offerStateId: string | undefined,
  orderStateId: string | undefined
): number {
  if (!countryId || !offerStateId || !orderStateId || offerStateId === orderStateId) {
    return 0;
  }
  const rawHops =
    stateHops(countryId as CountryId, offerStateId, orderStateId) ?? UNREACHABLE_HOP_EQUIV;
  const hops =
    SEA_LEG_ONLY_STATES.has(offerStateId) || SEA_LEG_ONLY_STATES.has(orderStateId)
      ? Math.max(rawHops, SEA_FREIGHT_HOP_EQUIV)
      : rawHops;
  if (!(hops > 0)) return 0;
  return Math.min(
    DOMESTIC_SERVICE_CROSS_STATE_MAX_SHARE,
    hops * DOMESTIC_SERVICE_CROSS_STATE_COST_PER_HOP
  );
}

/**
 * Replay settled market trades once and sum per-sector cross-state delivery
 * costs (anchor/turn) for domestic service sellers.
 */
export function computeCrossStateServiceDeliveryCosts(
  receipt: ProducerTradeReceipt,
  planSector?: ReadonlyMap<string, string>
): Map<string, number> {
  const bySectorId = new Map<string, number>();
  const offers = receipt.offers;
  const orders = receipt.orders;
  if (offers.length === 0 || orders.length === 0) return bySectorId;

  // Quick pre-check: skip the full trade replay if no offer is a priced domestic service.
  let hasPricedServiceOffer = false;
  for (let i = 0; i < offers.length; i++) {
    const o = offers[i];
    if (o.stateId && o.countryId && isCrossStatePricedDomesticService(o.commodity)) {
      hasPricedServiceOffer = true;
      break;
    }
  }
  if (!hasPricedServiceOffer) return bySectorId;

  const sectorCache = new Map<number, string | null>();
  forEachProducerTradeFlowIndexed(receipt, (isSale, offerIdx, orderIdx, _units, _price, amount) => {
    if (!isSale || !(amount > 0)) return;
    const offer = offers[offerIdx];
    if (!offer || !offer.stateId || !offer.countryId) return;
    if (!isCrossStatePricedDomesticService(offer.commodity)) return;
    const order = orders[orderIdx];
    if (!order || !order.stateId || order.stateId === offer.stateId) return;

    const rate = crossStateDeliveryRate(offer.countryId, offer.stateId, order.stateId);
    if (!(rate > 0)) return;

    let sectorId = sectorCache.get(offerIdx);
    if (sectorId === undefined) {
      const producerId = producerIdFromOfferId(offer.id);
      sectorId = producerId ? (planSector?.get(producerId) ?? producerId) : null;
      sectorCache.set(offerIdx, sectorId);
    }
    if (!sectorId) return;

    bySectorId.set(sectorId, (bySectorId.get(sectorId) ?? 0) + amount * rate);
  });

  return bySectorId;
}

/** Attach per-sector cross-state domestic service delivery costs onto settled funded receipts. */
export function applyCrossStateDeliveryCosts<T extends { crossStateDeliveryCost?: number }>(
  receiptsBySectorId: Map<string, T>,
  receipt: ProducerTradeReceipt,
  planSector?: ReadonlyMap<string, string>
): void {
  const bySectorId = computeCrossStateServiceDeliveryCosts(receipt, planSector);
  for (const [sectorId, cost] of bySectorId) {
    if (!(cost > 0)) continue;
    const existing = receiptsBySectorId.get(sectorId);
    if (existing) receiptsBySectorId.set(sectorId, { ...existing, crossStateDeliveryCost: cost });
  }
}
