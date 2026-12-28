/**
 * Constitutional formation guardrails and snap-election legitimacy scoring.
 */

import type { CoalitionPact } from "@/lib/db/types/governmentFormation";
import { pactSnapLegitimacyModifier } from "@/lib/coalitions/rules/pact";

export const POST_ELECTION_FORMATION_WINDOW_TURNS = 48;
export const DEFAULT_PARLIAMENTARY_TERM_TURNS = 208;

export const SNAP_BACKLASH_FLOOR = 0.88;
export const SNAP_RELIEF_CEILING = 1.03;

export type SnapLegitimacyReason =
  "pm-trigger" | "auto-snap" | "admin" | "regime-change" | "succession-law";

export type SnapLegitimacyVerdict =
  "deadlock_relief" | "standard" | "opportunistic" | "brazen_opportunism";

export interface SnapLegitimacyFactor {
  code: string;
  label: string;
  delta: number;
}

export interface SnapLegitimacyAssessment {
  /** 0..100 legitimacy score (50 = neutral; lower = opportunistic backlash; higher = deadlock relief). */
  score: number;
  verdict: SnapLegitimacyVerdict;
  /** Bounded campaign vote-weight multiplier for calling party/coalition ([0.88, 1.03]). */
  callingPartyModifier: number;
  /** Signed percentage delta for display (e.g. -8.5 or +2.0). */
  modifierPct: number;
  factors: SnapLegitimacyFactor[];
  summary: string;
}

export interface ElectionSnapLegitimacy extends SnapLegitimacyAssessment {
  callingPartyIds: string[];
}

export interface PostElectionFormationGuardrailInput {
  reason: SnapLegitimacyReason;
  governmentStatus: string;
  hasActiveConfidenceMotion: boolean;
  hasActiveAppointmentVote: boolean;
  currentTurn: number;
  /** End/resolution turn of the most recent completed lower-chamber election, if any. */
  lastElectionResolvedTurn: number | null;
  /** Turn the current government was formed/confirmed, if any. */
  governmentFormedTurn: number | null;
  governingPartyId: string | null;
  /** Party holding the plurality of seats in the newly elected chamber, if known. */
  largestPartyId: string | null;
  lostMajority: boolean;
  totalSeatsSupporting: number;
  majorityThreshold: number;
  /** Vacancy deadline turn if formation is in deadlock countdown. */
  pmVacancyDeadlineTurn?: number | null;
}

export interface PostElectionFormationGuardrailResult {
  blocked: boolean;
  reason: string | null;
}

/**
 * Evaluate whether an outgoing Head of Government is barred from calling a
 * unilateral snap election because a post-election formation window is active.
 *
 * Non-PM triggers (parliamentary auto-snap on vacancy deadlock, statutory
 * succession, regime-change settlements, admin) bypass this outgoing-PM block.
 */
export function evaluatePostElectionFormationGuardrail(
  input: PostElectionFormationGuardrailInput
): PostElectionFormationGuardrailResult {
  if (input.reason !== "pm-trigger") {
    return { blocked: false, reason: null };
  }

  if (input.hasActiveConfidenceMotion) {
    return {
      blocked: true,
      reason:
        "Cannot call a snap election while a post-election confidence vote is active. Wait for parliament to deliver its verdict.",
    };
  }

  if (input.hasActiveAppointmentVote) {
    return {
      blocked: true,
      reason:
        "Cannot call a snap election while a government formation appointment vote is active in parliament.",
    };
  }

  if (input.governmentStatus !== "formed") {
    return {
      blocked: true,
      reason:
        "Cannot call a unilateral snap election while government formation is pending. Parliament must form a government or allow the formation window to expire into deadlock.",
    };
  }

  const resolvedTurn = input.lastElectionResolvedTurn;
  if (resolvedTurn == null || !Number.isFinite(resolvedTurn)) {
    return { blocked: false, reason: null };
  }

  const turnsSinceElection = input.currentTurn - resolvedTurn;
  const inFormationWindow =
    turnsSinceElection >= 0 && turnsSinceElection < POST_ELECTION_FORMATION_WINDOW_TURNS;
  if (!inFormationWindow) {
    return { blocked: false, reason: null };
  }

  // If the vacancy/formation deadline has already expired into deadlock, allow dissolution.
  if (
    input.pmVacancyDeadlineTurn != null &&
    Number.isFinite(input.pmVacancyDeadlineTurn) &&
    input.currentTurn >= input.pmVacancyDeadlineTurn
  ) {
    return { blocked: false, reason: null };
  }

  const confirmedSinceElection =
    input.governmentFormedTurn != null && input.governmentFormedTurn >= resolvedTurn;
  if (confirmedSinceElection) {
    return { blocked: false, reason: null };
  }

  const lacksFreshMajority =
    input.lostMajority ||
    (input.majorityThreshold > 0 && input.totalSeatsSupporting < input.majorityThreshold);
  const lostPlurality =
    Boolean(input.largestPartyId) &&
    Boolean(input.governingPartyId) &&
    input.largestPartyId !== input.governingPartyId;

  if (lacksFreshMajority || lostPlurality) {
    const turnsLeft = Math.max(1, POST_ELECTION_FORMATION_WINDOW_TURNS - turnsSinceElection);
    return {
      blocked: true,
      reason: `Post-election formation guardrail active (${turnsLeft} turn${turnsLeft === 1 ? "" : "s"} remaining): an outgoing Head of Government cannot dissolve the newly elected chamber before parliament tests confidence or the plurality leader attempts to form a government.`,
    };
  }

  return { blocked: false, reason: null };
}

export interface SnapLegitimacyInput {
  reason: SnapLegitimacyReason;
  turnsSinceLastElection: number | null;
  termLengthTurns?: number;
  lostMajorityOrConfidence: boolean;
  governmentApproval: number;
  seatShare: number;
  majorityShare?: number;
  coalitionPact?: CoalitionPact | null;
  worstPactPenaltyInTerm?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundModifier(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Score a snap election call and derive the bounded campaign modifier for the
 * calling party/coalition.
 */
export function evaluateSnapLegitimacy(input: SnapLegitimacyInput): SnapLegitimacyAssessment {
  if (input.reason === "auto-snap") {
    return {
      score: 65,
      verdict: "deadlock_relief",
      callingPartyModifier: 1,
      modifierPct: 0,
      factors: [
        {
          code: "deadlock_expiry",
          label: "Automatic dissolution after government formation deadlock",
          delta: 15,
        },
      ],
      summary: "Constitutional deadlock dissolution (neutral campaign impact).",
    };
  }

  if (input.reason !== "pm-trigger") {
    return {
      score: 50,
      verdict: "standard",
      callingPartyModifier: 1,
      modifierPct: 0,
      factors: [],
      summary: "Non-discretionary dissolution (neutral campaign impact).",
    };
  }

  let score = 50;
  const factors: SnapLegitimacyFactor[] = [];
  const termLength =
    input.termLengthTurns != null &&
    Number.isFinite(input.termLengthTurns) &&
    input.termLengthTurns > 0
      ? input.termLengthTurns
      : DEFAULT_PARLIAMENTARY_TERM_TURNS;

  const progress =
    input.turnsSinceLastElection != null && Number.isFinite(input.turnsSinceLastElection)
      ? clamp(input.turnsSinceLastElection / termLength, 0, 1.5)
      : 0.6;

  // (a) Turns elapsed since last general election
  if (progress < 0.25) {
    score -= 28;
    factors.push({
      code: "very_early_call",
      label: "Called very early in the parliamentary term (<25% elapsed)",
      delta: -28,
    });
  } else if (progress < 0.5) {
    score -= 16;
    factors.push({
      code: "early_call",
      label: "Called less than halfway through the parliamentary term",
      delta: -16,
    });
  } else if (progress < 0.75) {
    score -= 5;
    factors.push({
      code: "midterm_call",
      label: "Called ahead of the regular election schedule",
      delta: -5,
    });
  } else {
    score += 8;
    factors.push({
      code: "late_term_call",
      label: "Called near the natural end of the parliamentary term",
      delta: 8,
    });
  }

  // (b) Parliamentary cause & seat margin
  const majorityShare =
    input.majorityShare != null && Number.isFinite(input.majorityShare) && input.majorityShare > 0
      ? input.majorityShare
      : 0.5;
  const seatShare = Number.isFinite(input.seatShare) ? clamp(input.seatShare, 0, 1) : 0.5;

  if (input.lostMajorityOrConfidence) {
    score += 22;
    factors.push({
      code: "lost_majority_or_confidence",
      label: "Government lost its parliamentary majority or coalition backing",
      delta: 22,
    });
  } else if (seatShare >= majorityShare + 0.06) {
    score -= 14;
    factors.push({
      code: "comfortable_majority",
      label: "Dissolved despite commanding a comfortable majority",
      delta: -14,
    });
  } else if (seatShare >= majorityShare) {
    score -= 6;
    factors.push({
      code: "working_majority",
      label: "Dissolved while still holding a working majority",
      delta: -6,
    });
  } else {
    score += 12;
    factors.push({
      code: "minority_mandate",
      label: "Minority government seeking a workable parliamentary mandate",
      delta: 12,
    });
  }

  // (c) Governing approval opportunism check
  const approval = Number.isFinite(input.governmentApproval)
    ? clamp(input.governmentApproval, 0, 100)
    : 50;

  if (!input.lostMajorityOrConfidence && seatShare >= majorityShare && approval >= 58) {
    score -= 10;
    factors.push({
      code: "poll_riding",
      label: "Opportunistic dissolution while riding high approval ratings",
      delta: -10,
    });
  } else if (approval <= 38) {
    score += 6;
    factors.push({
      code: "unpopular_accountability",
      label: "Submitting a struggling government to the electorate",
      delta: 6,
    });
  }

  const finalScore = Math.round(clamp(score, 0, 100));

  let verdict: SnapLegitimacyVerdict;
  let rawModifier: number;

  if (finalScore >= 65) {
    verdict = "deadlock_relief";
    rawModifier = 1 + ((finalScore - 65) / 35) * (SNAP_RELIEF_CEILING - 1);
  } else if (finalScore >= 45) {
    verdict = "standard";
    rawModifier = 1;
  } else if (finalScore >= 25) {
    verdict = "opportunistic";
    rawModifier = 1 - (0.02 + ((45 - finalScore) / 20) * 0.05);
  } else {
    verdict = "brazen_opportunism";
    rawModifier = 1 - (0.07 + ((25 - finalScore) / 25) * 0.05);
  }

  const pactMod = pactSnapLegitimacyModifier(input.coalitionPact, input.worstPactPenaltyInTerm);
  if (pactMod > 0) {
    factors.push({
      code: "pact_broken_by_partner",
      label: "Coalition partner withdrew from binding pact",
      delta: Math.round(pactMod * 500),
    });
  } else if (pactMod <= -0.05) {
    factors.push({
      code: "pact_broken_by_pm",
      label: "Prime Minister broke binding coalition pact",
      delta: Math.round(pactMod * 500),
    });
  } else if (pactMod < 0) {
    factors.push({
      code: "pact_strained",
      label: "Binding coalition pact is strained by breaches",
      delta: Math.round(pactMod * 500),
    });
  }

  const callingPartyModifier = roundModifier(
    clamp(rawModifier + pactMod, SNAP_BACKLASH_FLOOR, SNAP_RELIEF_CEILING)
  );
  const modifierPct = Math.round((callingPartyModifier - 1) * 1000) / 10;

  const summary =
    verdict === "brazen_opportunism"
      ? `Voters view this early dissolution as brazen opportunism (${modifierPct.toFixed(1)}% campaign backlash on the governing bloc).`
      : verdict === "opportunistic"
        ? `Voters see this snap election as opportunistic (${modifierPct.toFixed(1)}% campaign backlash on the governing bloc).`
        : verdict === "deadlock_relief"
          ? `Voters accept this dissolution as legitimate deadlock relief (${modifierPct >= 0 ? `+${modifierPct.toFixed(1)}` : modifierPct.toFixed(1)}% campaign boost for the governing bloc).`
          : pactMod !== 0
            ? `Voters weigh the coalition pact record in this snap election (${modifierPct >= 0 ? `+${modifierPct.toFixed(1)}` : modifierPct.toFixed(1)}% governing bloc impact).`
            : "Voters view this snap election as constitutionally routine (neutral campaign impact).";

  return {
    score: finalScore,
    verdict,
    callingPartyModifier,
    modifierPct,
    factors,
    summary,
  };
}

/**
 * Build the per-party election engine multiplier map from a persisted
 * `Election.snapLegitimacy` record. Returns undefined when neutral.
 */
export function buildSnapLegitimacyModifierByParty(
  snapLegitimacy:
    Pick<ElectionSnapLegitimacy, "callingPartyIds" | "callingPartyModifier"> | undefined
): Map<string, number> | undefined {
  if (!snapLegitimacy) return undefined;
  const mod = snapLegitimacy.callingPartyModifier;
  if (!Number.isFinite(mod) || Math.abs(mod - 1) < 0.0001) return undefined;
  const clamped = clamp(mod, SNAP_BACKLASH_FLOOR, SNAP_RELIEF_CEILING);
  const map = new Map<string, number>();
  for (const partyId of snapLegitimacy.callingPartyIds) {
    if (partyId) map.set(partyId, clamped);
  }
  return map.size > 0 ? map : undefined;
}
