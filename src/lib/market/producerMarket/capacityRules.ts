/** Owned plants and paid construction determine capacity; sales and quotes do not. */
import type { SectorBuildOrder } from "@/lib/db/types";
import {
  costReleasedThisTurn,
  deliveredFraction,
  queueUndeliveredCost,
  unitsDeliveredThisTurn,
} from "@/lib/corporations/buildDelivery";
import { CAPITAL_DEPRECIATION_PER_TURN } from "@/lib/market/capital";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { applyPlantChange, productiveCapacityUnits } from "@/lib/corporations/wholePlants/rules";
import { isMaterialBuildOrder } from "@/lib/corporations/rules/materialCapex";

/**
 * Whole-plant counters (gameConfig.wholePlantsStage on). Present only when the
 * stage is on; absent keeps today's continuous stock exactly.
 */
export interface ProducerWholePlants {
  /** Units in one plant of this sector. */
  plantUnits: number;
  /** Construction credit toward the next plant; does not produce. */
  creditUnits: number;
  /** Wear toward the next plant coming off. */
  wearUnits: number;
}

export interface ProducerCapacityState {
  completedTurn: number;
  /** Daily units on the current owned recipe basis, including parked capacity. */
  ownedDailyUnits: number;
  /** Actual acquisition cost remaining on the owned stock, never its selling value. */
  paidBookAnchor: number;
  buildQueue: readonly SectorBuildOrder[];
  wholePlants?: ProducerWholePlants;
}

/**
 * Most turns a producer opening may lag the previous turn. A turn whose economy
 * step failed leaves every plant on its last settled generation; the next turn
 * resumes from there with no production for the missed turns. A longer gap
 * needs reconciliation by hand.
 */
export const PRODUCER_CATCH_UP_TURNS = 6;

function nonNegative(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid ${label}`);
  return value;
}

/**
 * Validate the reconciled opening without advancing or consuming construction.
 * `openTurn` bounds orders already in flight. An advance can also
 * admit a paid order placed on `pendingOrderTurn` with its full value undelivered.
 */
export function validateProducerCapacityState(
  state: ProducerCapacityState,
  openTurn: number = state.completedTurn,
  pendingOrderTurn?: number
): void {
  if (!Number.isSafeInteger(state.completedTurn) || state.completedTurn < 0)
    throw new Error("Invalid capacity opening turn");
  nonNegative(state.ownedDailyUnits, "owned capacity");
  nonNegative(state.paidBookAnchor, "paid capacity basis");
  if (state.ownedDailyUnits === 0 && state.paidBookAnchor !== 0)
    throw new Error("Paid basis without owned capacity requires reconciliation");
  for (const order of state.buildQueue) {
    nonNegative(order.unitsOrdered, "ordered capacity");
    nonNegative(order.costPaidAnchor, "construction payment");
    if (isMaterialBuildOrder(order)) {
      if (
        !Number.isFinite(order.startTurn) ||
        !Number.isSafeInteger(order.onlineTurn) ||
        order.startTurn < 0 ||
        (order.startTurn > openTurn &&
          (order.startTurn !== pendingOrderTurn ||
            order.costPaidAnchor === 0 ||
            (order.unitsDelivered ?? 0) !== 0)) ||
        (order.unitsOrdered === 0 && order.costPaidAnchor !== 0) ||
        (order.unitsDelivered != null &&
          (!Number.isFinite(order.unitsDelivered) ||
            order.unitsDelivered < 0 ||
            order.unitsDelivered > order.unitsOrdered + 1e-6)) ||
        (order.escrowAnchor != null &&
          (!Number.isFinite(order.escrowAnchor) || order.escrowAnchor < 0))
      )
        throw new Error("Invalid unsettled construction schedule");
      continue;
    }
    if (
      !Number.isFinite(order.startTurn) ||
      !Number.isSafeInteger(order.onlineTurn) ||
      order.startTurn < 0 ||
      (order.startTurn > openTurn &&
        (order.startTurn !== pendingOrderTurn ||
          order.costPaidAnchor === 0 ||
          deliveredFraction(order, order.startTurn) !== 0)) ||
      order.onlineTurn < order.startTurn ||
      order.onlineTurn <= state.completedTurn ||
      (order.unitsOrdered === 0 && order.costPaidAnchor !== 0)
    )
      throw new Error("Invalid unsettled construction schedule");
  }
}

export function advanceProducerCapacity(input: {
  state: ProducerCapacityState;
  turn: number;
  activeFraction: number;
  /** Temporary recipe conversion; never changes owned stock or its paid basis. */
  operatingRecipeRatio: number;
  /** Additional physical depreciation, applied to units and paid basis together. */
  recessionCapacityFactor: number;
}) {
  const { state, turn } = input;
  if (
    !Number.isSafeInteger(state.completedTurn) ||
    state.completedTurn < 0 ||
    !Number.isSafeInteger(turn) ||
    turn <= state.completedTurn ||
    turn > state.completedTurn + 1 + PRODUCER_CATCH_UP_TURNS
  )
    throw new Error("Capacity requires the next unsettled turn");
  const pendingOrderTurn = turn;
  validateProducerCapacityState(state, turn - 1, pendingOrderTurn);
  nonNegative(input.activeFraction, "active fraction");
  nonNegative(input.operatingRecipeRatio, "operating recipe ratio");
  nonNegative(input.recessionCapacityFactor, "recession factor");
  if (input.activeFraction > 1 || input.recessionCapacityFactor > 1)
    throw new Error("Invalid physical capacity fraction");
  // Missed turns produce nothing, but construction still lands and plants
  // still age, so paid cost is never stranded in a dropped order.
  const emptyQueue = state.buildQueue.length === 0;
  const elapsed = turn - state.completedTurn;
  let deliveredDailyUnits = 0;
  let deliveredPaidCostAnchor = 0;
  if (!emptyQueue) {
    for (let t = state.completedTurn + 1; t <= turn; t++)
      for (const order of state.buildQueue) {
        // Material-gated orders advance strictly from post-clearing deliveries.
        if (isMaterialBuildOrder(order)) continue;
        // A single-tranche order reports its whole size on every turn from its
        // online turn, so only its online turn counts.
        if (t > order.onlineTurn) continue;
        deliveredDailyUnits += unitsDeliveredThisTurn(order, t);
        deliveredPaidCostAnchor += costReleasedThisTurn(order, t);
      }
  }
  const retention = (1 - CAPITAL_DEPRECIATION_PER_TURN) ** elapsed * input.recessionCapacityFactor;
  let ownedDailyUnits: number;
  let paidBookAnchor: number;
  let wholePlants: ProducerWholePlants | undefined;
  if (state.wholePlants) {
    // Whole plants: depreciation, recession and idle retirement fill the wear
    // counter; a plant comes off only when it reaches one plant, never the
    // last one. The paid basis falls with the plants that came off.
    const gross = state.ownedDailyUnits + deliveredDailyUnits;
    const change = applyPlantChange(
      {
        capitalStock: gross,
        plantUnitRemainder: state.wholePlants.creditUnits,
        plantWearUnits: state.wholePlants.wearUnits,
      },
      state.wholePlants.plantUnits,
      { lossUnits: gross * (1 - retention) }
    );
    ownedDailyUnits = nonNegative(change.capitalStock, "closing owned capacity");
    paidBookAnchor = nonNegative(
      ownedDailyUnits > 0
        ? (state.paidBookAnchor + deliveredPaidCostAnchor) * change.bookRetention
        : 0,
      "closing paid capacity basis"
    );
    wholePlants = {
      plantUnits: state.wholePlants.plantUnits,
      creditUnits: change.plantUnitRemainder,
      wearUnits: change.plantWearUnits,
    };
  } else {
    ownedDailyUnits = nonNegative(
      (state.ownedDailyUnits + deliveredDailyUnits) * retention,
      "closing owned capacity"
    );
    paidBookAnchor = nonNegative(
      (state.paidBookAnchor + deliveredPaidCostAnchor) * retention,
      "closing paid capacity basis"
    );
  }
  const buildQueue =
    emptyQueue ||
    state.buildQueue.every((order) => isMaterialBuildOrder(order) || order.onlineTurn > turn)
      ? (state.buildQueue as SectorBuildOrder[])
      : state.buildQueue.filter((order) => isMaterialBuildOrder(order) || order.onlineTurn > turn);
  const constructionInProgressAnchor = emptyQueue
    ? 0
    : nonNegative(queueUndeliveredCost(buildQueue, turn), "closing construction value");
  const capacityUnits = nonNegative(
    (productiveCapacityUnits(ownedDailyUnits, wholePlants?.creditUnits) *
      input.operatingRecipeRatio) /
      TURNS_PER_DAY,
    "per-turn operating capacity"
  );
  return {
    state: {
      completedTurn: turn,
      ownedDailyUnits,
      paidBookAnchor,
      buildQueue,
      ...(wholePlants ? { wholePlants } : {}),
    },
    capacityUnits,
    activeUnits: capacityUnits * input.activeFraction,
    deliveredDailyUnits,
    deliveredPaidCostAnchor,
    constructionInProgressAnchor,
    depreciationAnchor: state.paidBookAnchor + deliveredPaidCostAnchor - paidBookAnchor,
  };
}
