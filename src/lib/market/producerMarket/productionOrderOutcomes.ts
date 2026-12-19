/**
 * Production order observations feed shortage and price views without changing
 * trades. Lower-price steps count only what they bought, and orders sharing a
 * `quantityGroup` collapse into one group-capped observation so reservation
 * legs and their open-market fallback are never double-counted as demand.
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
  let groups:
    | Map<string, { outcome: Outcome; rawAsked: number; maxUnits: number; rawSpilled: number }>
    | undefined;
  let count = 0;
  for (let i = 0; i < results.length; i++) {
    const o = results[i];
    const source = byId.get(o.id, i);
    if (!source) continue;
    const lowerStep = (source.demandStep ?? 0) > 0;
    // Lower-price ladder steps count only what they actually bought.
    const rawRequested = lowerStep ? o.deliveredUnits : o.requestedUnits;
    const rawSpilled = lowerStep ? 0 : Math.min(rawRequested, spilloverUnits.get(o.id) ?? 0);
    const group = source.quantityGroup;
    if (group) {
      groups ??= new Map();
      const existing = groups.get(group.id);
      if (existing) {
        existing.rawAsked += rawRequested;
        existing.rawSpilled += rawSpilled;
        const capped = Math.min(existing.maxUnits, existing.rawAsked);
        existing.outcome.requestedUnits = capped;
        existing.outcome.deliveredUnits += o.deliveredUnits;
        if (existing.rawSpilled > 0) {
          existing.outcome.spilloverRequestedUnits = Math.min(capped, existing.rawSpilled);
          if (!existing.outcome.spilloverOrderId) existing.outcome.spilloverOrderId = o.id;
        }
        continue;
      }
      const maxUnits =
        typeof group.maximumUnits === "number" && Number.isFinite(group.maximumUnits)
          ? Math.max(0, group.maximumUnits)
          : Infinity;
      const requestedUnits = Math.min(maxUnits, rawRequested);
      const spilled = Math.min(requestedUnits, rawSpilled);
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
      groups.set(group.id, { outcome, rawAsked: rawRequested, maxUnits, rawSpilled });
      outcomes[count++] = outcome;
      continue;
    }
    const requestedUnits = rawRequested;
    const spilled = rawSpilled;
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
