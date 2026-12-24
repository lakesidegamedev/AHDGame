/**
 * Why an order's units stayed unfilled, read from the unsold offers left in
 * its book at close. Pure: plain data in, a reason out.
 */

/** Reasons an offer left in the book did not reach a buyer, closest to a sale first. */
export type OfferMissReason =
  "not_delivered" | "buyer_budget" | "not_eligible" | "price_above_limit";

export const OFFER_MISS_PRIORITY: readonly OfferMissReason[] = [
  "not_delivered",
  "buyer_budget",
  "not_eligible",
  "price_above_limit",
];
export const OFFER_MISS_RANK: Readonly<Record<OfferMissReason, number>> = {
  not_delivered: 0,
  buyer_budget: 1,
  not_eligible: 2,
  price_above_limit: 3,
};

/** What a buyer still wanted at close, with the limits that bound what it could take. */
export interface UnfilledDemand {
  missingUnits: number;
  maximumUnitPrice: number;
  /** Null means every offer in the book is allowed. */
  eligible: ReadonlySet<string> | null;
  supplierOfferId?: string;
  /** What the buyer could still spend: order cap and account funds, whichever is lower. */
  spendLeft: number;
}

export interface UnsoldOffer {
  id: string;
  unitPrice: number;
}

export interface UnsoldSupplyRow extends UnsoldOffer {
  units: number;
}

export type UnsoldEligibilitySplit = {
  eligible: UnsoldSupplyRow[];
  ineligible: UnsoldSupplyRow[];
};

export function indexedMissRank(
  rows: readonly UnsoldSupplyRow[],
  demand: UnfilledDemand,
  maxPrice: number,
  dust: number,
  cache: Map<ReadonlySet<string> | null, UnsoldEligibilitySplit>
): number {
  let split = cache.get(demand.eligible);
  if (!split) {
    split = { eligible: [], ineligible: [] };
    for (const row of rows)
      (demand.eligible && !demand.eligible.has(row.id) ? split.ineligible : split.eligible).push(
        row
      );
    cache.set(demand.eligible, split);
  }
  const firstAbove = (list: readonly UnsoldSupplyRow[], price: number) => {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].unitPrice <= price) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const eligibleEnd = firstAbove(split.eligible, maxPrice);
  const ineligibleAtRecipe = firstAbove(split.ineligible, maxPrice);
  const ineligibleEnd = firstAbove(split.ineligible, Math.min(maxPrice, demand.maximumUnitPrice));
  let nearest =
    eligibleEnd < split.eligible.length || ineligibleAtRecipe < split.ineligible.length
      ? OFFER_MISS_RANK.price_above_limit
      : OFFER_MISS_PRIORITY.length;
  for (let ri = ineligibleEnd; ri < ineligibleAtRecipe; ri++)
    if (split.ineligible[ri].units > dust) nearest = OFFER_MISS_RANK.price_above_limit;
  const budgetThreshold = demand.missingUnits * (1 - 1e-9);
  for (let ri = 0; ri < eligibleEnd; ri++) {
    const row = split.eligible[ri];
    if (row.units <= dust) continue;
    // `split.eligible` is sorted ascending by unitPrice and already filtered to
    // eligible offers, so the first non-dust row determines the best possible
    // rank across all remaining eligible rows.
    if (row.unitPrice > demand.maximumUnitPrice) {
      nearest = Math.min(nearest, OFFER_MISS_RANK.price_above_limit);
      break;
    }
    if (demand.spendLeft < row.unitPrice * budgetThreshold) {
      return OFFER_MISS_RANK.buyer_budget;
    }
    return OFFER_MISS_RANK.not_delivered;
  }
  if (nearest > OFFER_MISS_RANK.not_eligible) {
    for (let ri = 0; ri < ineligibleEnd; ri++)
      if (split.ineligible[ri].units > dust) {
        nearest = OFFER_MISS_RANK.not_eligible;
        break;
      }
  }
  return nearest;
}

/**
 * Why this buyer did not take this unsold offer. Null when the buyer only
 * ever dealt with another named supplier, so the offer was never its to take.
 */
export function offerMissReason(
  demand: UnfilledDemand,
  offer: UnsoldOffer
): OfferMissReason | null {
  if (demand.supplierOfferId && demand.supplierOfferId !== offer.id) return null;
  if (offer.unitPrice > demand.maximumUnitPrice) return "price_above_limit";
  if (demand.eligible && !demand.eligible.has(offer.id)) return "not_eligible";
  if (demand.spendLeft < offer.unitPrice * demand.missingUnits * (1 - 1e-9)) return "buyer_budget";
  return "not_delivered";
}

/** Best reason across several buyers of one offer: the one nearest to a sale. */
export function bestMissReason(
  demands: readonly UnfilledDemand[],
  offer: UnsoldOffer
): OfferMissReason | null {
  let best = OFFER_MISS_PRIORITY.length;
  for (const demand of demands) {
    const reason = offerMissReason(demand, offer);
    if (reason == null) continue;
    best = Math.min(best, OFFER_MISS_RANK[reason]);
    if (best === 0) break;
  }
  return best < OFFER_MISS_PRIORITY.length ? OFFER_MISS_PRIORITY[best] : null;
}

/** Units of buyers' unfilled demand by why this seller's ask did not meet it. */
export function unservedByReason(
  demands: readonly UnfilledDemand[],
  offer: UnsoldOffer
): Partial<Record<OfferMissReason, number>> {
  const out: Partial<Record<OfferMissReason, number>> = {};
  for (const demand of demands) {
    const reason = offerMissReason(demand, offer);
    if (reason == null) continue;
    out[reason] = (out[reason] ?? 0) + demand.missingUnits;
  }
  return out;
}

/**
 * Remaining clearing spending budget per account after settled purchase costs.
 * Mirrors the clearing solver's `budgets` map: opening cash plus final
 * intra-turn credit line, minus settled purchase spend, excluding seller
 * revenue earned during clearing (which cannot fund same-turn purchases).
 */
export function remainingClearingBudgets(
  openingCash: ReadonlyMap<string, number>,
  clearingCredit: Readonly<Record<string, number>> | undefined,
  spentByAccount: ReadonlyMap<string, number>
): Map<string, number> {
  const remaining = new Map<string, number>();
  for (const [id, cash] of openingCash) {
    const open = Number.isFinite(cash) && cash > 0 ? cash : 0;
    const credit = clearingCredit?.[id];
    const line = typeof credit === "number" && Number.isFinite(credit) && credit > 0 ? credit : 0;
    const rawSpent = spentByAccount.get(id);
    const spent =
      typeof rawSpent === "number" && Number.isFinite(rawSpent) && rawSpent > 0 ? rawSpent : 0;
    remaining.set(id, Math.max(0, open + line - spent));
  }
  return remaining;
}
