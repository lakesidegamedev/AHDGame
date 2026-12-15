/**
 * Faster builds for plants whose output is in deep shortage.
 *
 * Construction is a pure function of an order's `startTurn`/`onlineTurn`
 * (see corporations/buildDelivery.ts). Each outstanding order in a sector
 * whose own output clears into a market more than SHORTAGE_BUILD_UNMET_THRESHOLD
 * unmet has its REMAINING build time multiplied by SHORTAGE_BUILD_TIME_FACTOR,
 * once per order. The
 * window is rewritten so the share already delivered at the current turn is
 * unchanged: no capacity or construction-in-progress jumps, the rest of the
 * order just arrives sooner. Covers orders placed before the switch and new
 * ones, through one engine path rather than every place an order is created.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import type { SectorBuildOrder } from "@/lib/db/types";
import { deliveredFraction } from "@/lib/corporations/buildDelivery";
import { minAcceleratedRemainingTurns } from "@/lib/corporations/rules/capexPacing";
import { isMaterialBuildOrder } from "@/lib/corporations/rules/materialCapex";

export const SHORTAGE_BUILD_UNMET_THRESHOLD = 0.1;
export const SHORTAGE_BUILD_TIME_FACTOR = 0.5;

/** Output-rate-weighted unmet share of the books a sector sells into, 0..1. */
export function sectorOutputUnmetShare(
  supplyRates: Partial<Record<CommodityType, number>> | null | undefined,
  balances: ReadonlyMap<CommodityType, { supply: number; demand: number }> | null | undefined
): number {
  if (!supplyRates || !balances) return 0;
  let rateSum = 0;
  let weighted = 0;
  for (const [commodity, rate] of Object.entries(supplyRates) as [CommodityType, number][]) {
    if (!(rate > 0)) continue;
    const bal = balances.get(commodity);
    const unmet = bal && bal.demand > 0 ? Math.max(0, bal.demand - bal.supply) / bal.demand : 0;
    rateSum += rate;
    weighted += rate * unmet;
  }
  return rateSum > 0 ? weighted / rateSum : 0;
}

/**
 * The accelerated window for one outstanding order, or null when it should
 * not change (already accelerated, already due, or degenerate). Keeps the
 * delivered fraction at `currentTurn` identical; the new `onlineTurn` is an
 * integer so the turn's `$pull` of landed orders still matches it.
 */
export function acceleratedBuildWindow(
  order: SectorBuildOrder,
  currentTurn: number,
  factor: number = SHORTAGE_BUILD_TIME_FACTOR
): { startTurn: number; onlineTurn: number } | null {
  if (order.reservedBuildId || order.accelerated === true) return null;
  // Material-gated orders enable double-shift material procurement (`accelerated: true`)
  // without rewriting calendar dates or conjuring undelivered materials.
  if (isMaterialBuildOrder(order)) {
    const deliveredNow = deliveredFraction(order, currentTurn);
    if (!(deliveredNow < 1)) return null;
    return { startTurn: order.startTurn, onlineTurn: order.onlineTurn };
  }
  const remaining = order.onlineTurn - currentTurn;
  if (!(remaining > 1)) return null;
  const deliveredNow = deliveredFraction(order, currentTurn);
  const minRemaining = minAcceleratedRemainingTurns({
    unitsOrdered: order.unitsOrdered,
    plantUnits: order.plantUnits,
    undeliveredFraction: 1 - deliveredNow,
  });
  const onlineTurn = currentTurn + Math.max(minRemaining, Math.ceil(remaining * factor));
  if (!(onlineTurn < order.onlineTurn)) return null;
  if (!(order.onlineTurn - order.startTurn > 0)) {
    // No ramp window: nothing delivered yet, only the landing turn moves.
    return { startTurn: order.startTurn, onlineTurn };
  }
  const f = deliveredNow;
  if (!(f < 1)) return null;
  // Solve (currentTurn - s') / (onlineTurn - s') = ramp for s', where ramp is
  // the share of the linear window done once any re-anchored base is removed.
  const base = order.deliveryBaseFraction ?? 0;
  const ramp = base < 1 ? (f - base) / (1 - base) : 0;
  const startTurn =
    ramp <= 0
      ? Math.min(order.startTurn, currentTurn)
      : (currentTurn - ramp * onlineTurn) / (1 - ramp);
  return { startTurn, onlineTurn };
}

/**
 * One positional update per order to accelerate, matched by the order's
 * immutable identity so a concurrently placed order is never touched.
 */
export function shortageBuildSpeedupOps(args: {
  sectorId: unknown;
  outstanding: readonly SectorBuildOrder[];
  currentTurn: number;
  unmetShare: number;
  now: Date;
  /** Remaining-time multiplier; defaults to SHORTAGE_BUILD_TIME_FACTOR. */
  factor?: number;
}): Array<{
  updateOne: {
    filter: Record<string, unknown>;
    update: { $set: Record<string, unknown> };
    arrayFilters: Record<string, unknown>[];
  };
}> {
  const { sectorId, outstanding, currentTurn, unmetShare, now } = args;
  const factor = args.factor ?? SHORTAGE_BUILD_TIME_FACTOR;
  if (!(unmetShare > SHORTAGE_BUILD_UNMET_THRESHOLD)) return [];
  const ops = [];
  for (const order of outstanding) {
    const next = acceleratedBuildWindow(order, currentTurn, factor);
    if (!next) continue;
    ops.push({
      updateOne: {
        filter: { _id: sectorId },
        update: {
          $set: {
            "buildQueue.$[o].startTurn": next.startTurn,
            "buildQueue.$[o].onlineTurn": next.onlineTurn,
            "buildQueue.$[o].accelerated": true,
            // The completion turn the player was quoted, kept so the sector
            // page can say what was brought forward.
            "buildQueue.$[o].acceleratedFromTurn": order.onlineTurn,
            updatedAt: now,
          },
        },
        arrayFilters: [
          {
            "o.startTurn": order.startTurn,
            "o.onlineTurn": order.onlineTurn,
            "o.unitsOrdered": order.unitsOrdered,
            "o.accelerated": { $ne: true },
          },
        ],
      },
    });
  }
  return ops;
}

/**
 * Funded-turn build speedup. The legacy pass reads the formula ledger, which a
 * funded turn does not produce, so on funded worlds the speedup never fired.
 * Here each plant's shortage is its main product's measured book pressure
 * (units asked over delivered, see shortageGrowthRules), turned into an unmet
 * share (1 - 1/pressure), and its outstanding orders are shortened by
 * `factor` once, through the same window rewrite as the legacy rule.
 */
export function fundedShortageBuildOps(args: {
  sectors: readonly {
    _id: unknown;
    buildQueue?: readonly SectorBuildOrder[] | null;
    mothballed?: boolean | null;
    pressure: number | undefined;
  }[];
  currentTurn: number;
  factor: number | undefined;
  now: Date;
}): ReturnType<typeof shortageBuildSpeedupOps> {
  const factor = args.factor;
  if (!(typeof factor === "number" && factor > 0 && factor < 1)) return [];
  return args.sectors.flatMap((s) => {
    const pressure = s.pressure;
    if (s.mothballed === true || !(typeof pressure === "number" && pressure > 1)) return [];
    const outstanding = (s.buildQueue ?? []).filter(
      (o) => isMaterialBuildOrder(o) || o.onlineTurn > args.currentTurn
    );
    if (outstanding.length === 0) return [];
    return shortageBuildSpeedupOps({
      sectorId: s._id,
      outstanding,
      currentTurn: args.currentTurn,
      unmetShare: 1 - 1 / pressure,
      now: args.now,
      factor,
    });
  });
}
