// src/lib/centralBank/fomc.ts
/**
 * Pure FOMC committee logic. No DB, no clock - deterministic and unit-testable.
 *
 * Each governor seat has a hawk/dove alignment. A seat's preferred move is the
 * sign of the Taylor-rule step it would take on its own (the same rule the
 * autonomous single chair uses in `nppChairAutoRate.ts`, tilted by alignment).
 * The chair proposes a motion; every seat's ballot is a direction (hike/cut/hold)
 * and it "agrees" with the motion when the directions match.
 *
 * A motion passes on a majority of votes cast, with the chair breaking ties in
 * favor of a motion they support. Vacant seats and abstaining governors do not
 * count against the motion; if no ballots are cast at all, the motion fails.
 */

import {
  computeNppChairRateTarget,
  computeNppChairRateStep,
} from "@/lib/nppAutonomy/nppChairAutoRate";
import { resolveEffectiveInflationSignal } from "@/lib/nppAutonomy/rules/chairToolkit";
import type { ChairAlignment } from "@/lib/centralBank/chairAlignment";
import type { ChairActivityInputs } from "@/lib/nppAutonomy/rules/chairRateTarget";
import type { FomcVote, FomcBallot, FomcSeat } from "@/lib/db/types/centralBank";

/** Below this absolute rate step (pp) a seat prefers to hold rather than move. */
export const FOMC_MOVE_THRESHOLD = 0.125;

/** Macro inputs shared by every seat when it forms a view for one meeting. */
export interface FomcMacroContext {
  neutralRate: number;
  inflationRate: number;
  targetInflation: number;
  gdpGrowth: number;
  currentRate: number;
  /** Optional consumer expected annual CPI (%) when expectations mode is active. */
  expectedInflation?: number;
  /** Optional measured activity inputs (prevents raw GDP noise from voting HIKE in deflation). */
  activity?: ChairActivityInputs;
  /** Legislated central-bank mandate inflation weight multiplier (neutral 1). */
  cbInflationWeightMult?: number;
}

/**
 * The signed rate step (pp) a seat of the given alignment would take on its own.
 * Positive ⇒ wants to hike, negative ⇒ wants to cut.
 */
export function seatDesiredStep(alignment: ChairAlignment, ctx: FomcMacroContext): number {
  const target = computeNppChairRateTarget({
    neutralRate: ctx.neutralRate,
    inflationRate: ctx.inflationRate,
    targetInflation: ctx.targetInflation,
    gdpGrowth: ctx.gdpGrowth,
    alignment,
    expectedInflation: ctx.expectedInflation,
    activity: ctx.activity,
    cbInflationWeightMult: ctx.cbInflationWeightMult,
  });
  const effectiveInflation = resolveEffectiveInflationSignal(
    ctx.inflationRate,
    ctx.targetInflation,
    ctx.expectedInflation
  );
  return computeNppChairRateStep({
    currentRate: ctx.currentRate,
    targetRate: target,
    alignment,
    inflationGap: effectiveInflation - ctx.targetInflation,
    neutralRate: ctx.neutralRate,
  });
}

/** Direction implied by a signed step, applying the hold deadband. */
export function directionFromStep(step: number): FomcVote {
  if (step > FOMC_MOVE_THRESHOLD) return "hike";
  if (step < -FOMC_MOVE_THRESHOLD) return "cut";
  return "hold";
}

/** The move a seat would cast for on its own. */
export function seatPreferredVote(alignment: ChairAlignment, ctx: FomcMacroContext): FomcVote {
  return directionFromStep(seatDesiredStep(alignment, ctx));
}

/**
 * The chair's motion for a meeting. When `canChangeRate` is false (per-term cap
 * hit, cooldown active, or command economy) the chair can only table a hold.
 * `proposedDelta` is the signed pp applied to primeRate if the motion passes.
 */
export function proposeChairMotion(
  chairAlignment: ChairAlignment,
  ctx: FomcMacroContext,
  opts: { canChangeRate: boolean }
): { motion: FomcVote; proposedDelta: number } {
  const step = seatDesiredStep(chairAlignment, ctx);
  const dir = directionFromStep(step);
  if (!opts.canChangeRate || dir === "hold") return { motion: "hold", proposedDelta: 0 };
  return { motion: dir, proposedDelta: step };
}

/** A ballot agrees with the motion when it points the same direction. */
export function ballotAgrees(ballot: FomcVote, motion: FomcVote): boolean {
  return ballot === motion;
}

/** Count the governors occupying seats; vacancies do not count toward motions. */
export function seatedCount(board: readonly Pick<FomcSeat, "occupantType">[]): number {
  return board.filter((seat) => seat.occupantType !== "vacant").length;
}

/** Strict majority of the seated governors. */
export function majorityThreshold(seatedGovernorCount: number): number {
  return Math.floor(seatedGovernorCount / 2) + 1;
}

/**
 * Whether the committee can actually carry a motion right now.
 *
 * A board with at least one seated governor can carry a motion with a unanimous
 * vote. Only a board with no seated governors is dead; in that case the chair
 * sets the rate directly.
 */
export function boardCanCarryMotions(board: readonly Pick<FomcSeat, "occupantType">[]): boolean {
  return seatedCount(board) > 0;
}

/**
 * Ballots that still belong to a seated governor. Auto ballots can outlive a
 * seat vacated mid-meeting (term expiry, removal); counting them would show
 * more votes than seated members.
 */
export function seatedBallots<B extends { seatId: string }>(
  ballots: readonly B[],
  board: readonly { seatId: string; occupantType: string }[]
): B[] {
  const seated = new Set(board.filter((s) => s.occupantType !== "vacant").map((s) => s.seatId));
  const seen = new Set<string>();
  return ballots.filter((b) => {
    if (!seated.has(b.seatId) || seen.has(b.seatId)) return false;
    seen.add(b.seatId);
    return true;
  });
}

export interface FomcTally {
  agree: number;
  disagree: number;
  /** Seated governors without a ballot (no-shows / abstentions). */
  abstain: number;
  /** Votes needed to clinch early (strict majority of seated governors). */
  needed: number;
  /** True once remaining uncast ballots cannot change the outcome. */
  decided: boolean;
  /** Whether the motion passes given the ballots currently cast. */
  passed: boolean;
}

/**
 * Tally a motion against the ballots cast by seated governors.
 *
 * Abstentions do not count as opposition: at resolution a motion passes if
 * `agree > disagree`, or on a tie (`agree === disagree > 0`) when the seated
 * chair's ballot agrees with the motion. If no governor casts a ballot, the
 * motion fails. `decided` is true only once remaining uncast ballots cannot
 * flip the outcome, preserving the full voting window when absent governors
 * could still outvote or uphold the motion.
 */
export function tallyMeeting(
  ballots: readonly Pick<FomcBallot, "seatId" | "vote">[],
  motion: FomcVote,
  seatedGovernorCount: number,
  chairSeatId?: string | null
): FomcTally {
  const cast = ballots.length;
  let agree = 0;
  let chairHasVoted = false;
  let chairAgrees = false;
  for (const b of ballots) {
    const agrees = ballotAgrees(b.vote, motion);
    if (agrees) agree++;
    if (chairSeatId && b.seatId === chairSeatId) {
      chairHasVoted = true;
      if (agrees) chairAgrees = true;
    }
  }
  const disagree = cast - agree;
  const abstain = Math.max(0, seatedGovernorCount - cast);
  const needed = majorityThreshold(seatedGovernorCount);
  const passed = cast > 0 && (agree > disagree || (agree === disagree && chairAgrees));

  const chairCouldAgree = chairAgrees || (Boolean(chairSeatId) && !chairHasVoted && abstain > 0);
  const bestAgree = agree + abstain;
  const canStillPass =
    bestAgree > 0 && (bestAgree > disagree || (bestAgree === disagree && chairCouldAgree));

  const worstDisagree = disagree + abstain;
  const canStillFail =
    (agree === 0 && worstDisagree === 0) ||
    agree < worstDisagree ||
    (agree === worstDisagree && !chairAgrees);

  const decided = !canStillPass || !canStillFail;
  return { agree, disagree, abstain, needed, decided, passed };
}
