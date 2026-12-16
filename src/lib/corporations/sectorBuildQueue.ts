/**
 * Build-queue presentation summary (plants tier).
 *
 * A sector's `buildQueue` is an array of orders, each with its own delivery
 * turn. Every surface that shows a sector in a LIST (the sectors table, the CEO
 * build summary, the untapped-market card) needs the same one-line answer:
 * how much capacity is on the way, and when does the next of it land.
 *
 * Doing that inline three times produced three different answers on the first
 * pass — one summed `unitsOrdered` over the whole queue, one showed only the
 * head order, one showed the LAST `onlineTurn` instead of the soonest. So it
 * lives here, once, as a pure function.
 */

import type { SectorBuildOrder } from "@/lib/db/types/corporation";
import {
  nextArrivalTurn as orderNextArrivalTurn,
  steadyUnitsPerTurn,
  undeliveredUnits,
} from "@/lib/corporations/buildDelivery";

export interface BuildQueueSummary {
  /** Number of outstanding orders. */
  orders: number;
  /** Total capacity units on order across the whole queue (output units/day). */
  unitsOrdered: number;
  /**
   * Capacity units still UNDER construction (not yet delivered) across the
   * queue. Equals `unitsOrdered` for legacy all-at-once orders; for smooth
   * orders it is the not-yet-built remainder, which falls a slice per turn.
   */
  unitsRemaining: number;
  /** Per order, units ordered and delivered as of the settled turn, for whole-plant counts. */
  orderUnits?: { unitsOrdered: number; unitsDelivered: number }[];
  /**
   * Capacity units arriving each turn from smooth orders still ramping in
   * (a slice per turn until the order's online turn). 0 when every outstanding
   * order lands all at once or in whole-plant steps that skip turns
   * (see `steadyUnitsPerTurn`).
   */
  unitsPerTurn: number;
  /** Turn the LAST outstanding order finishes. Null when the queue is empty. */
  lastOnlineTurn: number | null;
  /** Turn the SOONEST outstanding order lands. Null when the queue is empty. */
  nextOnlineTurn: number | null;
  /**
   * Soonest turn any outstanding order next adds capacity. Earlier than
   * `nextOnlineTurn` when a whole-plant order steps a plant in mid-build.
   */
  nextArrivalTurn?: number | null;
  /**
   * Turns until `nextOnlineTurn`, floored at 0. Null when the queue is empty.
   * Floored rather than allowed negative: an order whose turn has passed but
   * which the turn processor has not yet converted reads as "landing now", not
   * as a negative countdown.
   */
  turnsRemaining: number | null;
}

/**
 * Summarize a sector's outstanding build orders as of `currentTurn`.
 *
 * Returns null for an absent or empty queue, so callers can render nothing
 * without also having to check `orders === 0` — "no builds under way" is the
 * common case and should not need a second test at every call site.
 */
export function summarizeBuildQueue(
  queue: SectorBuildOrder[] | null | undefined,
  currentTurn: number,
  /** Last turn whose deliveries landed. Delivery counts stop here, as on the sector page. */
  settledTurn: number = currentTurn
): BuildQueueSummary | null {
  if (!Array.isArray(queue) || queue.length === 0) return null;

  let unitsOrdered = 0;
  let unitsRemaining = 0;
  const orderUnits: BuildQueueSummary["orderUnits"] = [];
  const deliveredAt = Math.min(currentTurn, settledTurn);
  let nextOnlineTurn: number | null = null;
  let lastOnlineTurn: number | null = null;
  let unitsPerTurn = 0;
  let nextArrivalTurn: number | null = null;
  for (const order of queue) {
    const units = Number.isFinite(order?.unitsOrdered) ? order.unitsOrdered : 0;
    if (units > 0) {
      unitsOrdered += units;
      unitsRemaining += undeliveredUnits(order, deliveredAt);
      orderUnits.push({
        unitsOrdered: units,
        unitsDelivered: units - undeliveredUnits(order, deliveredAt),
      });
      unitsPerTurn += steadyUnitsPerTurn(order, currentTurn);
      const arrival = orderNextArrivalTurn(order, currentTurn);
      if (arrival != null && (nextArrivalTurn == null || arrival < nextArrivalTurn))
        nextArrivalTurn = arrival;
    }
    const online = order?.onlineTurn;
    if (Number.isFinite(online) && (nextOnlineTurn == null || online < nextOnlineTurn)) {
      nextOnlineTurn = online;
    }
    if (Number.isFinite(online) && (lastOnlineTurn == null || online > lastOnlineTurn)) {
      lastOnlineTurn = online;
    }
  }

  return {
    orders: queue.length,
    unitsOrdered,
    unitsRemaining,
    orderUnits,
    unitsPerTurn,
    lastOnlineTurn,
    nextOnlineTurn,
    nextArrivalTurn,
    turnsRemaining: nextOnlineTurn == null ? null : Math.max(0, nextOnlineTurn - currentTurn),
  };
}
