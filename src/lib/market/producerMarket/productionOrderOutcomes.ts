/**
 * Production order observations feed shortage and price views without changing
 * trades. productionOrderOutcomes counts lower-price steps only when delivered.
 */
import type { ProducerEconomyResult } from "./productionTypes";
import type { ProducerMarketResult, PurchaseOrder } from "./rules";
import { markTrustedPlainRows } from "./receiptPlainRows";

/** Compact observations for downstream price and shortage views; never mutates a fill. */
export function productionOrderOutcomes(
  orders:
    readonly PurchaseOrder[] | { get(id: string, resultIndex?: number): PurchaseOrder | undefined },
  results: ProducerMarketResult["orders"],
  spilloverUnits: ReadonlyMap<string, number>
) {
  // The receipt can be in clearing order while results are in ID order.
  // Settlement has already indexed the receipt for cash transfers.
  const byId = "get" in orders ? orders : new Map(orders.map((order) => [order.id, order]));
  type Outcome = ProducerEconomyResult["orderOutcomes"][number];
  const outcomes = new Array<Outcome>(results.length);
  let count = 0;
  for (let i = 0; i < results.length; i++) {
    const o = results[i];
    const source = byId.get(o.id, i);
    if (!source) continue;
    const lowerStep = (source.demandStep ?? 0) > 0;
    // Lower-price ladder steps count only what they actually bought.
    const requestedUnits = lowerStep ? o.deliveredUnits : o.requestedUnits;
    const spilled = lowerStep ? 0 : Math.min(requestedUnits, spilloverUnits.get(o.id) ?? 0);
    // Keep the receipt field order. Most purchases have neither optional tag.
    const outcome: Outcome =
      source.stateId && source.id.startsWith("public:")
        ? {
            commodity: source.commodity,
            book: source.book,
            accountId: source.accountId,
            stateId: source.stateId,
            requestedUnits,
            deliveredUnits: o.deliveredUnits,
          }
        : {
            commodity: source.commodity,
            book: source.book,
            accountId: source.accountId,
            requestedUnits,
            deliveredUnits: o.deliveredUnits,
          };
    if (spilled > 0) {
      outcome.spilloverRequestedUnits = spilled;
      outcome.spilloverOrderId = o.id;
    }
    outcomes[count++] = outcome;
  }
  outcomes.length = count;
  return markTrustedPlainRows(outcomes);
}
