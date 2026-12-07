/**
 * Same-turn spillover of final demand (gameConfig.producerSpilloverStage >= 1).
 *
 * A household whose wanted good has no seller left (its lane sold out) keeps
 * its money. Realistically it substitutes: part of that budget goes to other
 * things it buys that are still on the shelves. After the first clearing, this
 * moves SUBSTITUTION_SHARE of each buyer's stranded spend onto its other lanes
 * that have unsold supply, in proportion to what the buyer wanted there, and
 * the market clears once more at the same posted prices. Offers never change, so
 * prices and the glut logic are untouched: only volume moves, and a buyer can
 * still spend no more than its own cash.
 *
 * Pure: orders, first-clearing outcomes and unsold supply in, new orders out.
 * `extraUnits` names the units each order gained from spillover, so fill and
 * shortage measures can tell substitution orders from first-choice demand.
 */
import type { PurchaseOrder } from "./rules";

export const SUBSTITUTION_SHARE = 0.7;

export interface SpilloverStats {
  /** Spend the buyers wanted in sold-out lanes and could not place. */
  strandedSpend: number;
  /** Extra spend offered to lanes that still had supply. */
  extraRequested: number;
}

export function spilloverOrders(input: {
  orders: readonly PurchaseOrder[];
  /** Accounts whose orders may spill (households). */
  accounts: ReadonlySet<string>;
  /** First-clearing outcome per order id. */
  outcomes: ReadonlyMap<string, { cost: number; deliveredUnits: number }>;
  /** Unsold units per [commodity, book] lane after the first clearing. */
  unsoldUnits: ReadonlyMap<string, number>;
  laneKey: (commodity: string, book: string) => string;
  share: number;
}): { orders: PurchaseOrder[]; stats: SpilloverStats; extraUnits: Map<string, number> } {
  const share = Number.isFinite(input.share) ? Math.max(0, Math.min(1, input.share)) : 0;
  const wanted = (o: PurchaseOrder) =>
    Math.min(o.units * o.maximumUnitPrice, o.maximumSpend ?? Number.MAX_VALUE);
  const byAccount = new Map<string, PurchaseOrder[]>();
  for (const o of input.orders) {
    if (
      !input.accounts.has(o.accountId) ||
      o.supplierOfferId ||
      o.quantityGroup ||
      (o.demandStep && o.demandStep > 0)
    )
      continue;
    const rows = byAccount.get(o.accountId) ?? [];
    rows.push(o);
    byAccount.set(o.accountId, rows);
  }
  const remUnsold = new Map<string, number>();
  for (const [lane, u] of input.unsoldUnits) {
    if (Number.isFinite(u) && u > 1e-9) remUnsold.set(lane, u);
  }
  interface OpenTarget {
    order: PurchaseOrder;
    lane: string;
    weight: number;
  }
  const activeAccounts: { pool: number; open: OpenTarget[] }[] = [];
  let stranded = 0;
  for (const rows of byAccount.values()) {
    let accountStranded = 0;
    const open: OpenTarget[] = [];
    for (const o of rows) {
      const want = wanted(o);
      if (!(want > 0) || !Number.isFinite(want)) continue;
      const lane = input.laneKey(o.commodity, o.book);
      if ((remUnsold.get(lane) ?? 0) > 1e-9) open.push({ order: o, lane, weight: want });
      else {
        // Stranded is demand the lane could not serve: units that did not arrive,
        // valued at the buyer's ceiling. A lane that sold out but still delivered
        // every unit asked for, at a price under the ceiling, strands nothing.
        const delivered = input.outcomes.get(o.id)?.deliveredUnits ?? 0;
        accountStranded += Math.max(0, o.units - delivered) * o.maximumUnitPrice;
      }
    }
    stranded += accountStranded;
    const pool = accountStranded * share;
    if (pool > 0 && open.length > 0) activeAccounts.push({ pool, open });
  }
  const extraById = new Map<string, number>();
  let requested = 0;
  // Cap total spillover per lane to its unsold stock; re-spread overflow to remaining open lanes.
  while (activeAccounts.length > 0) {
    const proposals: {
      acct: { pool: number; open: OpenTarget[] };
      order: PurchaseOrder;
      lane: string;
      spend: number;
      units: number;
    }[] = [];
    const laneDemand = new Map<string, number>();
    for (const acct of activeAccounts) {
      if (!(acct.pool > 1e-12)) continue;
      const live = acct.open.filter((t) => (remUnsold.get(t.lane) ?? 0) > 1e-9);
      const total = live.reduce((s, r) => s + r.weight, 0);
      if (!(total > 0)) continue;
      for (const t of live) {
        const spend = (acct.pool * t.weight) / total;
        const units = t.order.maximumUnitPrice > 0 ? spend / t.order.maximumUnitPrice : 0;
        if (!(units > 0)) continue;
        proposals.push({ acct, order: t.order, lane: t.lane, spend, units });
        laneDemand.set(t.lane, (laneDemand.get(t.lane) ?? 0) + units);
      }
    }
    if (proposals.length === 0) break;
    const saturated = new Map<string, number>();
    for (const [lane, demand] of laneDemand) {
      const cap = remUnsold.get(lane) ?? 0;
      if (demand > cap * (1 + 1e-12)) saturated.set(lane, cap / demand);
    }
    if (saturated.size === 0) {
      for (const p of proposals) {
        extraById.set(p.order.id, (extraById.get(p.order.id) ?? 0) + p.spend);
        requested += p.spend;
      }
      break;
    }
    for (const p of proposals) {
      const scale = saturated.get(p.lane);
      if (scale == null) continue;
      const take = p.spend * scale;
      extraById.set(p.order.id, (extraById.get(p.order.id) ?? 0) + take);
      requested += take;
      p.acct.pool = Math.max(0, p.acct.pool - take);
    }
    for (const lane of saturated.keys()) remUnsold.set(lane, 0);
  }
  const spendGroupExtra = new Map<string, number>();
  for (const o of input.orders) {
    const extra = extraById.get(o.id);
    if (extra && o.spendGroup) {
      spendGroupExtra.set(o.spendGroup.id, (spendGroupExtra.get(o.spendGroup.id) ?? 0) + extra);
    }
  }
  const extraUnits = new Map<string, number>();
  const orders = input.orders.map((o) => {
    const extra = extraById.get(o.id);
    const groupExtra = o.spendGroup ? spendGroupExtra.get(o.spendGroup.id) : undefined;
    if (!extra && !groupExtra) return o;
    const spendGroup =
      o.spendGroup && groupExtra
        ? { ...o.spendGroup, maximumSpend: o.spendGroup.maximumSpend + groupExtra }
        : o.spendGroup;
    if (!extra) return { ...o, ...(spendGroup ? { spendGroup } : {}) };
    const baseSpend = wanted(o);
    const spend = baseSpend + extra;
    const raisedCeiling = o.units * o.maximumUnitPrice > baseSpend * (1 + 1e-12);
    const units = raisedCeiling
      ? o.units + (o.maximumUnitPrice > 0 ? extra / o.maximumUnitPrice : 0)
      : spend / o.maximumUnitPrice;
    if (units > o.units) extraUnits.set(o.id, units - o.units);
    return {
      ...o,
      units,
      maximumSpend: spend,
      ...(spendGroup ? { spendGroup } : {}),
    };
  });
  return { orders, stats: { strandedSpend: stranded, extraRequested: requested }, extraUnits };
}
