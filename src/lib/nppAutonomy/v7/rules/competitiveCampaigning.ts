import type { NppMemoryEvent } from "@/lib/db/types/npp";
import { countRecentMemoryKind } from "./politicalMemory";

/** Support gap (points) within which a race counts as a toss-up / competitive contest. */
export const COMPETITIVE_RACE_GAP_MAX = 12;

/** Support lead above which a candidate sits in a safe seat and conserves funds. */
export const SAFE_RACE_LEAD_MIN = 25;

/** Support deficit below which a race is a blowout and extra spend is wasteful. */
export const BLOWOUT_DEFICIT_MIN = 28;

export interface RaceCompetitivenessInput {
  isCandidate: boolean;
  /** Candidate's own support (0..100). */
  ownSupport: number;
  /** Strongest rival's support in the same race (0..100), or null if unopposed. */
  strongestRivalSupport: number | null;
  /** Turns remaining until election resolves, or null if unknown. */
  turnsToElection: number | null;
}

export interface RaceCompetitivenessAdjustment {
  /** Multiplier on campaign + advertise priority in [0.45, 1.80]. Neutral = 1.0. */
  campaignSpendMultiplier: number;
  /** Multiplier on party donation + donor-base building in [0.60, 1.40]. */
  reserveRedirectMultiplier: number;
  classification: "tossup" | "lean" | "safe" | "blowout" | "idle";
}

/**
 * Pure competitiveness-weighted campaign targeting (NPP engine 7).
 * Consumes election candidate support already loaded in `buildNppSignalLookup`
 * (zero extra DB queries): rallies and ads surge in close races, while safe
 * seats and lost causes conserve cash or support the party treasury.
 */
export function computeRaceCompetitivenessMultiplier(
  input: RaceCompetitivenessInput
): RaceCompetitivenessAdjustment {
  if (!input.isCandidate || input.strongestRivalSupport == null) {
    return {
      campaignSpendMultiplier: 1,
      reserveRedirectMultiplier: 1,
      classification: "idle",
    };
  }

  const margin = input.ownSupport - input.strongestRivalSupport;
  const absMargin = Math.abs(margin);
  const lateBoost = input.turnsToElection != null && input.turnsToElection <= 24 ? 1.15 : 1.0;

  if (absMargin <= COMPETITIVE_RACE_GAP_MAX) {
    const closeness = 1 - absMargin / COMPETITIVE_RACE_GAP_MAX;
    const raw = (1.25 + closeness * 0.4) * lateBoost;
    return {
      campaignSpendMultiplier: Math.round(Math.min(1.8, raw) * 100) / 100,
      reserveRedirectMultiplier: 0.65,
      classification: "tossup",
    };
  }

  if (margin >= SAFE_RACE_LEAD_MIN) {
    return {
      campaignSpendMultiplier: 0.5,
      reserveRedirectMultiplier: 1.35,
      classification: "safe",
    };
  }

  if (margin <= -BLOWOUT_DEFICIT_MIN) {
    return {
      campaignSpendMultiplier: 0.45,
      reserveRedirectMultiplier: 1.3,
      classification: "blowout",
    };
  }

  return {
    campaignSpendMultiplier: Math.round(1.05 * lateBoost * 100) / 100,
    reserveRedirectMultiplier: 0.95,
    classification: "lean",
  };
}

/**
 * Escalating voter favorability penalty when an NPP repeatedly lets its own
 * business holdings decide legislative votes (NPP engine 7, building on 6.14.0).
 * First recent conflict costs 1 point; repeat offenses scale up to 3 points.
 */
export function scaledSelfInterestPenalty(
  memory: readonly NppMemoryEvent[] | undefined,
  currentTurn: number,
  windowTurns = 96
): number {
  const prior = countRecentMemoryKind(memory, "self_interested_vote", currentTurn, windowTurns);
  return Math.min(3, 1 + prior);
}
