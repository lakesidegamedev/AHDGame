import { COLD_CAPACITY_UPKEEP_FRACTION } from "@/lib/corporations/investment/rules";
import { STRATEGY_TRANSITION_TURNS } from "@/lib/constants/sectorStrategyTypes";
import { eraLaborMultiplier, getSectorLaborShare } from "@/lib/labour/laborCost";

/**
 * Hardware's own payroll intensity. 0.2625 is the 0.3 it had before, times the
 * stage 1 relief live worlds already billed (0.875), so retiring that relief in
 * the phase 1 recalibration does not raise hardware payroll.
 */
export const HARDWARE_LABOR_INTENSITY = 0.2625;

/** Explicit plants price payroll for their production method, including a retool in progress. */
export function plantLaborShare(args: {
  sectorType: string;
  strategyId?: string;
  transitionFromStrategyId?: string | null;
  transitionStartTurn?: number | null;
  currentTurn: number;
  year?: number;
}): number {
  const baseline = getSectorLaborShare(args.sectorType, args.year);
  if (args.sectorType !== "technology") return baseline;
  const share = (strategyId: string | undefined) =>
    strategyId === "hardware" ? HARDWARE_LABOR_INTENSITY * eraLaborMultiplier(args.year) : baseline;
  const target = share(args.strategyId);
  if (!args.transitionFromStrategyId || args.transitionStartTurn == null) return target;
  const progress = Math.min(
    1,
    Math.max(0, (args.currentTurn - args.transitionStartTurn) / STRATEGY_TRANSITION_TURNS)
  );
  const source = share(args.transitionFromStrategyId);
  return source + (target - source) * progress;
}

/** Plant services per unit, priced at the era's nominal output basket. */
export const PLANT_OVERHEAD_OUTPUT_SHARE = 0.036;

/**
 * Share of that overhead that is fixed to the plant's active capacity rather
 * than to what it produced. Site services, plant management and compliance
 * staffing are carried whether the line runs full or starved, so a plant that
 * sells or makes little of its capacity pays the same bill on less revenue.
 * At full utilization the split is invisible (fixed and variable halves are
 * equal), so a fully running plant is billed exactly as before.
 */
export const PLANT_OVERHEAD_FIXED_SHARE = 0.5;

/**
 * Upkeep share on idle capacity of a running plant under the funded low-use
 * cost stage (gameConfig.producerLowUseCostStage >= 1): a tenth of the usual
 * cold share. A fully mothballed plant pays none, so parked plants stop losing
 * money.
 */
export const LOW_USE_COLD_UPKEEP_FRACTION = 0.005;

/**
 * Positive process overhead. Payroll, materials and idle-site upkeep are
 * separate bills. The nominal basket already carries the world's era price
 * level; market scarcity and target margin never enter, so the fixed half
 * does not grow when a shortage lifts the selling price. A plant that produced
 * nothing this turn is billed nothing, as before (disaster and halt paths own
 * that case).
 */
export function computePlantOverhead(args: {
  nominalDailyRevenue: number;
  capacity: number;
  producedUnits: number;
  turnsPerDay: number;
  mothballed: boolean;
  /** Share of capacity not mothballed, 0..1. Absent means fully active. */
  activeFraction?: number;
}): number {
  const { nominalDailyRevenue, capacity, producedUnits, turnsPerDay, mothballed } = args;
  if (
    mothballed ||
    ![nominalDailyRevenue, capacity, producedUnits, turnsPerDay].every(Number.isFinite) ||
    nominalDailyRevenue <= 0 ||
    capacity <= 0 ||
    producedUnits <= 0 ||
    turnsPerDay <= 0
  )
    return 0;
  const active = Number.isFinite(args.activeFraction)
    ? Math.max(0, Math.min(1, args.activeFraction as number))
    : 1;
  const billedUnits =
    (1 - PLANT_OVERHEAD_FIXED_SHARE) * producedUnits +
    PLANT_OVERHEAD_FIXED_SHARE * Math.max(producedUnits, capacity * active);
  return (nominalDailyRevenue / capacity / turnsPerDay) * billedUnits * PLANT_OVERHEAD_OUTPUT_SHARE;
}

export function standingProducerSiteBills(input: {
  nominalHourlyCapacityValue: number;
  activeFraction: number;
  financialPenaltyPercent: number;
  coldUpkeepWaived?: boolean;
  coldShareOverride?: number;
}): { running: number; idle: number; upkeep: number } {
  const { nominalHourlyCapacityValue, activeFraction, financialPenaltyPercent } = input;
  const coldShare = input.coldUpkeepWaived
    ? 0
    : Math.min(
        COLD_CAPACITY_UPKEEP_FRACTION,
        Math.max(0, input.coldShareOverride ?? COLD_CAPACITY_UPKEEP_FRACTION)
      );
  if (
    ![nominalHourlyCapacityValue, activeFraction, financialPenaltyPercent].every(Number.isFinite) ||
    nominalHourlyCapacityValue < 0 ||
    activeFraction < 0 ||
    activeFraction > 1 ||
    financialPenaltyPercent < 0
  )
    throw new Error("Invalid producer site cost basis");
  const upkeepShare =
    PLANT_OVERHEAD_OUTPUT_SHARE * (activeFraction + coldShare * (1 - activeFraction));
  const running =
    nominalHourlyCapacityValue * (upkeepShare + (activeFraction * financialPenaltyPercent) / 100);
  const idle = nominalHourlyCapacityValue * (PLANT_OVERHEAD_OUTPUT_SHARE * coldShare);
  const upkeep = nominalHourlyCapacityValue * upkeepShare;
  if (!Number.isFinite(running) || !Number.isFinite(idle))
    throw new Error("Producer site cost overflow");
  return { running, idle, upkeep };
}

/** Funded-market site invoices depend on owned capacity, never the asking price or sales. */
export function standingProducerSiteBill(input: {
  nominalHourlyCapacityValue: number;
  activeFraction: number;
  financialPenaltyPercent: number;
  /** Funded-market transition window: idle capacity of an over-built plant pays no upkeep. */
  coldUpkeepWaived?: boolean;
  /** Funded market, low-use cost stage: idle and parked capacity pays this share instead. */
  coldShareOverride?: number;
}): number {
  return standingProducerSiteBills(input).running;
}
