/**
 * Public buyers and producer plants share scarce market supply fairly.
 *
 * Settlement takes orders of equal priority in id order, and a public order's
 * id embeds its country code, so whatever the home-first pass leaves on a
 * world book went to governments alphabetically: on live turn 663 Japan took
 * the last ordnance and Russia, the United Kingdom and every later country got
 * none. With gameConfig.producerPublicFairShareStage on, public world-book
 * orders are flagged so settleProducerMarket clears each price level across
 * them together, pro rata to what each still wants. Plain data in, plain data
 * out. Producer input orders use the same allocation without a stage switch.
 * Shared budgets are capped simultaneously before any sibling spends them.
 */
import type { PurchaseOrder } from "./rules";

/** gameConfig.producerPublicFairShareStage: >= 1 shares world-book levels across public buyers. */
export function publicFairShareOn(stage: number | null | undefined): boolean {
  return (stage ?? 0) >= 1;
}

/**
 * Flag world-book and country-book orders that name a country, plus state-tagged
 * freight orders, so public and investment buyers share scarce supply pro rata
 * alongside households instead of clearing alphabetically by account id.
 */
export function markPublicFairShare<T extends PurchaseOrder>(orders: T[]): T[] {
  for (const order of orders) {
    if (
      ((order.book === "world" || order.book.startsWith("country:")) && order.countryId) ||
      (order.commodity === "freight" && order.stateId)
    )
      order.fairShare = true;
  }
  return orders;
}

/**
 * Split `supply` across rows pro rata to `weight`, never giving a row more
 * than its `cap`. A capped row's unused share goes back to the others in the
 * same proportions (water filling). Rows with no weight or no cap get 0. The
 * result is in input order and its sum is min(supply, total cap).
 */
export function proRataShares(
  supply: number,
  rows: readonly { weight: number; cap: number }[]
): number[] {
  const len = rows.length;
  const shares = new Array<number>(len).fill(0);
  let left = supply;
  const open: number[] = [];
  for (let i = 0; i < len; i++) {
    const row = rows[i];
    if (row.weight > 0 && row.cap > 0) open.push(i);
  }
  let openCount = open.length;
  while (openCount > 0 && left > 0) {
    let weight = 0;
    for (let k = 0; k < openCount; k++) weight += rows[open[k]].weight;
    let nextOpen = 0;
    let anyCapped = false;
    for (let k = 0; k < openCount; k++) {
      const i = open[k];
      const row = rows[i];
      if ((left * row.weight) / weight >= row.cap) {
        shares[i] = row.cap;
        left = Math.max(0, left - row.cap);
        anyCapped = true;
      } else {
        open[nextOpen++] = i;
      }
    }
    if (!anyCapped) {
      for (let k = 0; k < openCount; k++) {
        const i = open[k];
        shares[i] = (left * rows[i].weight) / weight;
      }
      break;
    }
    openCount = nextOpen;
  }
  return shares;
}

/** Cap simultaneous shares before paying, so siblings cannot spend each other's budget by id. */
export function capSharedShares(
  shares: readonly number[],
  limits: readonly (readonly { id: string; units: number }[])[]
): number[] {
  const totals = new Map<string, number>();
  const caps = new Map<string, number>();
  const len = limits.length;
  for (let i = 0; i < len; i++) {
    const row = limits[i];
    const share = shares[i];
    for (let j = 0; j < row.length; j++) {
      const limit = row[j];
      totals.set(limit.id, (totals.get(limit.id) ?? 0) + share);
      const prevCap = caps.get(limit.id);
      if (prevCap === undefined || limit.units < prevCap) caps.set(limit.id, limit.units);
    }
  }
  // Most funded books have enough shared cash. Avoid visiting every limit a
  // second time when the proposed allocation already fits every joint cap.
  let fits = true;
  for (const [id, cap] of caps) {
    if (totals.get(id)! > cap) {
      fits = false;
      break;
    }
  }
  if (fits) return shares.slice();
  const out = new Array<number>(len);
  for (let i = 0; i < len; i++) {
    let scale = 1;
    const row = limits[i];
    for (let j = 0; j < row.length; j++) {
      const id = row[j].id;
      const total = totals.get(id)!;
      if (total > 0) {
        const ratio = Math.max(0, caps.get(id)!) / total;
        if (ratio < scale) scale = ratio;
      }
    }
    out[i] = shares[i] * scale;
  }
  return out;
}
