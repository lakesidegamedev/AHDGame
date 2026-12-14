/**
 * Sublinear site build pacing rules.
 *
 * A single facility builds in its sector's base duration; larger orders scale
 * duration logarithmically and obey a per-site physical throughput ceiling so
 * ordering hundreds of thousands of sites in one state cannot multiply build
 * speed linearly.
 *
 * Pure: plain data in, plain data out. No DB, clock, env, or randomness.
 */
import type { SectorBuildOrder } from "@/lib/db/types/corporation";
import { undeliveredUnits } from "@/lib/corporations/buildDelivery";

/** Logarithmic duration slope as project size grows beyond one facility. */
const CAPEX_PACING_LOG_SLOPE = 0.25;

/** Maximum whole facilities one sector site can deliver per turn under normal pacing. */
const CAPEX_MAX_SITE_PLANTS_PER_TURN = 25;

/** Maximum whole facilities per turn even after emergency shortage double-shift acceleration. */
const CAPEX_SHORTAGE_SPEEDUP_MAX_SITE_PLANTS_PER_TURN = 37.5;

/**
 * Total undelivered capacity units currently in flight on a sector's build queue.
 * Used to keep stacked orders on the same site within the site pacing envelope.
 */
export function queuedUndeliveredUnitsTotal(
  queue: readonly SectorBuildOrder[] | null | undefined,
  currentTurn: number
): number {
  if (!Array.isArray(queue) || queue.length === 0) return 0;
  let total = 0;
  for (const order of queue) {
    if (!order) continue;
    const remaining = undeliveredUnits(order, currentTurn);
    if (Number.isFinite(remaining) && remaining > 0) total += remaining;
  }
  return total;
}

/**
 * Effective build duration (in turns) for a new order on one sector site.
 *
 * - One facility (or less) with an empty queue returns `baseTurns` unchanged.
 * - Multi-facility orders scale duration by `1 + 0.25 * ln(totalPlants)` and
 *   cannot exceed `CAPEX_MAX_SITE_PLANTS_PER_TURN` facilities/turn on the site.
 */
export function pacedBuildTurns(input: {
  baseTurns: number;
  unitsOrdered: number;
  plantUnits: number;
  queuedUndeliveredUnits?: number;
}): number {
  const safeBase =
    Number.isFinite(input.baseTurns) && input.baseTurns >= 1 ? Math.round(input.baseTurns) : 1;
  const safePlantUnits =
    Number.isFinite(input.plantUnits) && input.plantUnits > 0 ? input.plantUnits : 1;
  const orderedPlants =
    Number.isFinite(input.unitsOrdered) && input.unitsOrdered > 0
      ? input.unitsOrdered / safePlantUnits
      : 1;
  const queuedPlants =
    typeof input.queuedUndeliveredUnits === "number" &&
    Number.isFinite(input.queuedUndeliveredUnits) &&
    input.queuedUndeliveredUnits > 0
      ? input.queuedUndeliveredUnits / safePlantUnits
      : 0;
  const totalPlants = Math.max(1, orderedPlants + queuedPlants);
  if (totalPlants <= 1) return safeBase;

  const logTurns = Math.ceil(safeBase * (1 + CAPEX_PACING_LOG_SLOPE * Math.log(totalPlants)));
  const capTurns = Math.ceil(totalPlants / CAPEX_MAX_SITE_PLANTS_PER_TURN);
  return Math.max(safeBase, logTurns, capTurns);
}

/**
 * Shortest remaining window an accelerated order may drop to without breaching
 * the emergency per-site facility ceiling.
 */
export function minAcceleratedRemainingTurns(order: {
  unitsOrdered: number;
  plantUnits?: number;
  undeliveredFraction?: number;
}): number {
  const plantUnits =
    typeof order.plantUnits === "number" &&
    Number.isFinite(order.plantUnits) &&
    order.plantUnits > 0
      ? order.plantUnits
      : null;
  if (plantUnits == null) return 1;
  const share =
    typeof order.undeliveredFraction === "number" && Number.isFinite(order.undeliveredFraction)
      ? Math.max(0, Math.min(1, order.undeliveredFraction))
      : 1;
  const remainingPlants = (Math.max(0, order.unitsOrdered) * share) / plantUnits;
  if (!(remainingPlants > 0)) return 1;
  return Math.max(1, Math.ceil(remainingPlants / CAPEX_SHORTAGE_SPEEDUP_MAX_SITE_PLANTS_PER_TURN));
}
