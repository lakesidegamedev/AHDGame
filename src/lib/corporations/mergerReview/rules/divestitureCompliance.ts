/**
 * Pure compliance evaluation and progress reporting for Competition Act /
 * merger-review `pendingDivestiture` orders.
 */

import {
  MERGER_REMEDY_OVERDUE_ESCALATION_TURNS,
  MERGER_REMEDY_OVERDUE_MAX_FINE_RATE,
  overdueDivestitureFineRate,
} from "../constants";

export type DivestitureComplianceReason =
  "no_sectors_held" | "below_threshold" | "over_threshold" | "invalid_order";

export interface DivestitureComplianceEvaluation {
  satisfied: boolean;
  reason: DivestitureComplianceReason;
  sharePercent: number;
  thresholdPercent: number;
}

export interface DivestitureComplianceProgress {
  currentSharePercent: number;
  thresholdPercent: number;
  groupSectorCount: number;
  dueTurn: number;
  turnsRemaining: number;
  turnsOverdue: number;
  isOverdue: boolean;
  /** Applicable per-turn fine rate as a fraction (0 when not overdue, 0.05..0.30 when overdue). */
  currentFineRate: number;
  /** Next escalating fine tier rate if overdue and not yet at cap; null at cap or when not overdue. */
  nextFineRate: number | null;
  /** Turns until the next fine escalation (null when not overdue or already at cap). */
  nextEscalationInTurns: number | null;
  satisfied: boolean;
}

/**
 * Determine whether a corporation's controlled group has satisfied a standing
 * `pendingDivestiture` order.
 *
 * Satisfied when EITHER:
 *  - the group holds no active sectors of the ordered type in the ordered country, OR
 *  - the industry has no measurable basis, OR
 *  - the group's market share is strictly below `thresholdPercent`.
 */
export function evaluateDivestitureCompliance(input: {
  countryId?: string | null;
  thresholdPercent: number;
  sharePercent: number;
  groupSectorCount?: number;
  hasIndustryBasis?: boolean;
}): DivestitureComplianceEvaluation {
  const thresholdPercent = input.thresholdPercent;
  const sharePercent = Number.isFinite(input.sharePercent)
    ? Math.max(0, Math.round(input.sharePercent * 100) / 100)
    : 0;

  if (!input.countryId || !Number.isFinite(thresholdPercent) || thresholdPercent <= 0) {
    return {
      satisfied: false,
      reason: "invalid_order",
      sharePercent,
      thresholdPercent: Number.isFinite(thresholdPercent) ? thresholdPercent : 0,
    };
  }

  if (typeof input.groupSectorCount === "number" && input.groupSectorCount <= 0) {
    return {
      satisfied: true,
      reason: "no_sectors_held",
      sharePercent: 0,
      thresholdPercent,
    };
  }

  if (input.hasIndustryBasis === false || sharePercent < thresholdPercent) {
    return {
      satisfied: true,
      reason: "below_threshold",
      sharePercent,
      thresholdPercent,
    };
  }

  return {
    satisfied: false,
    reason: "over_threshold",
    sharePercent,
    thresholdPercent,
  };
}

/**
 * Compute live compliance progress and fine tier telemetry for a standing
 * divestiture order so the CEO Office / notices banner can display exact share,
 * countdown, and escalating fine tier.
 */
export function buildDivestitureComplianceProgress(input: {
  countryId: string;
  thresholdPercent: number;
  dueTurn: number;
  currentSharePercent: number;
  groupSectorCount: number;
  currentTurn: number;
}): DivestitureComplianceProgress {
  const evaluation = evaluateDivestitureCompliance({
    countryId: input.countryId,
    thresholdPercent: input.thresholdPercent,
    sharePercent: input.currentSharePercent,
    groupSectorCount: input.groupSectorCount,
    hasIndustryBasis: input.groupSectorCount > 0 || input.currentSharePercent > 0,
  });
  const currentTurn = Number.isFinite(input.currentTurn) ? Math.trunc(input.currentTurn) : 0;
  const dueTurn = Number.isFinite(input.dueTurn) ? Math.trunc(input.dueTurn) : 0;
  const isOverdue = currentTurn > dueTurn;
  const turnsOverdue = isOverdue ? currentTurn - dueTurn : 0;
  const turnsRemaining = isOverdue ? 0 : Math.max(0, dueTurn - currentTurn);

  const currentFineRate = isOverdue ? overdueDivestitureFineRate(turnsOverdue) : 0;
  let nextFineRate: number | null = null;
  let nextEscalationInTurns: number | null = null;

  if (isOverdue && currentFineRate < MERGER_REMEDY_OVERDUE_MAX_FINE_RATE) {
    const currentBand = Math.floor((turnsOverdue - 1) / MERGER_REMEDY_OVERDUE_ESCALATION_TURNS);
    const nextBandStart = (currentBand + 1) * MERGER_REMEDY_OVERDUE_ESCALATION_TURNS + 1;
    nextEscalationInTurns = Math.max(1, nextBandStart - turnsOverdue);
    nextFineRate = overdueDivestitureFineRate(nextBandStart);
  }

  return {
    currentSharePercent: evaluation.sharePercent,
    thresholdPercent: evaluation.thresholdPercent,
    groupSectorCount: Math.max(0, Math.trunc(input.groupSectorCount)),
    dueTurn,
    turnsRemaining,
    turnsOverdue,
    isOverdue,
    currentFineRate,
    nextFineRate,
    nextEscalationInTurns,
    satisfied: evaluation.satisfied,
  };
}
