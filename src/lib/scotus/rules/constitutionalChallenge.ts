import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { tallyBench, type CaseAxis, type SeatedJusticeLean } from "@/lib/courts/benchTally";
import type { LeadershipRole } from "@/lib/db/types/leadership";
import type {
  ChallengeStandingRole,
  ConstitutionalChallengeStatus,
  ConstitutionalChallengeTally,
  ConstitutionalChallengeTargetType,
  ConstitutionalChallengeVoteChoice,
} from "@/lib/db/types/constitutionalChallenge";
import {
  DEFAULT_PAC_CONTRIBUTION_LAW,
  type PacContributionLawSettings,
} from "@/lib/pacs/rules/contributionLaws";

export const CONSTITUTIONAL_CHALLENGE_TARGET_TYPES: readonly ConstitutionalChallengeTargetType[] = [
  "governor_executive_order",
  "pac_contribution_law",
  "pac_audit",
];

export const CONSTITUTIONAL_CHALLENGE_STATUSES: readonly ConstitutionalChallengeStatus[] = [
  "pending",
  "stayed",
  "upheld",
  "struck_down",
];

/** Turns a filer must wait after their previous constitutional challenge before filing another. */
export const CONSTITUTIONAL_CHALLENGE_FILING_COOLDOWN_TURNS = 6;

/** Reference filing fee constant (US dollars / anchors); kept at 0 until treasury fee collection is wired. */
export const CONSTITUTIONAL_CHALLENGE_FILING_FEE_ANCHORS = 0;

/** Turns player justices have to vote. After that the votes cast decide the case. */
export const CONSTITUTIONAL_CHALLENGE_VOTING_TURNS = 24;

/** Voting ends a turn before the measure lapses, or the ruling would change nothing. */
export function challengeVotingCloseTurn(filedAtTurn: number, measureEndsAtTurn?: number): number {
  const full = filedAtTurn + CONSTITUTIONAL_CHALLENGE_VOTING_TURNS;
  return measureEndsAtTurn == null
    ? full
    : Math.max(filedAtTurn + 1, Math.min(full, measureEndsAtTurn - 1));
}

export function challengeVotingClosed(
  challenge: { filedAtTurn: number; votingClosesAtTurn?: number },
  currentTurn: number
): boolean {
  return (
    currentTurn >= (challenge.votingClosesAtTurn ?? challengeVotingCloseTurn(challenge.filedAtTurn))
  );
}

/** Campaign-finance enforcement is regulatory, so right-leaning justices tend to quash it. */
export const PAC_AUDIT_CHALLENGE_LEAN = -2;

/** Minimum majority threshold for a standard 9-seat SCOTUS bench. */
export const CONSTITUTIONAL_CHALLENGE_STANDARD_BENCH_SIZE = 9;

export const US_CONGRESSIONAL_LEADERSHIP_STANDING_ROLES: readonly LeadershipRole[] = [
  "speaker_of_the_house",
  "majority_leader_house",
  "minority_leader_house",
  "majority_leader_senate",
  "minority_leader_senate",
];

export interface ChallengeStandingContext {
  countryId: string;
  isPartyChair: boolean;
  isSittingGovernor: boolean;
  isCongressionalLeader: boolean;
  isAffectedPacHead: boolean;
}

/**
 * Return the strongest qualifying standing role for filing a US constitutional
 * challenge, or `null` when the actor lacks standing.
 */
export function resolveChallengeStandingRole(
  ctx: ChallengeStandingContext
): ChallengeStandingRole | null {
  if (!countryHasFeature("supremeCourtDocket", ctx.countryId.toUpperCase())) return null;
  if (ctx.isCongressionalLeader) return "congressional_leader";
  if (ctx.isSittingGovernor) return "governor";
  if (ctx.isPartyChair) return "party_chair";
  if (ctx.isAffectedPacHead) return "pac_head";
  return null;
}

/**
 * Check whether an actor has standing to file a US constitutional challenge.
 * Eligible: US party chairs, sitting governors, congressional leadership
 * (Speaker / Majority / Minority Leaders), or affected PAC heads.
 */
export function hasChallengeStanding(ctx: ChallengeStandingContext): boolean {
  return resolveChallengeStandingRole(ctx) !== null;
}

export interface JusticeChallengeIdeology {
  economicLean: number | null | undefined;
  socialLean: number | null | undefined;
}

export interface ChallengeTargetProfile {
  axis: CaseAxis;
  /** [-5, +5] ideological lean of the challenged order or law. */
  targetLean: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Bounded deterministic ideological alignment score in [-1, +1] for an NPP or
 * historical justice evaluating a challenged measure.
 *
 * - Positive score: justice aligns ideologically with the measure -> leans uphold.
 * - Negative score: justice opposes the measure ideologically -> leans strike_down.
 * - Zero: neutral / insufficient lean signal.
 */
export function computeJusticeChallengeAlignment(
  justice: JusticeChallengeIdeology,
  target: ChallengeTargetProfile
): number {
  const justiceLean = clamp(
    target.axis === "economic" ? (justice.economicLean ?? 0) : (justice.socialLean ?? 0),
    -5,
    5
  );
  const clampedTarget = clamp(target.targetLean, -5, 5);
  if (justiceLean === 0 || clampedTarget === 0) return 0;
  const raw = (justiceLean * clampedTarget) / 25;
  return Math.round(clamp(raw, -1, 1) * 1000) / 1000;
}

/**
 * Map a justice's deterministic alignment score to a vote choice, returning
 * `null` (abstention) when the alignment is exactly neutral.
 */
export function suggestAutomatedJusticeVote(
  justice: JusticeChallengeIdeology,
  target: ChallengeTargetProfile
): ConstitutionalChallengeVoteChoice | null {
  const score = computeJusticeChallengeAlignment(justice, target);
  if (score > 0) return "uphold";
  if (score < 0) return "strike_down";
  return null;
}

export interface ChallengeVoteSeatInput {
  seatNumber: number;
  automated: boolean;
  economicLean: number | null | undefined;
  socialLean: number | null | undefined;
  playerVote?: ConstitutionalChallengeVoteChoice;
}

export interface ChallengeTallyResult {
  outcome: "pending" | "upheld" | "struck_down";
  requiredVotes: number;
  tally: ConstitutionalChallengeTally;
}

/**
 * Tally seated player ballots and automated (NPP/historical) ideological votes
 * by reusing `tallyBench` from `src/lib/courts/benchTally.ts`.
 *
 * A ruling settles as soon as either side reaches a strict majority of seated
 * justices (`Math.floor(seatedCount / 2) + 1`), or once every seated justice
 * has resolved their stance (ties uphold the challenged measure under the
 * presumption of constitutionality). Once voting has closed, justices who did not
 * vote count as abstaining.
 */
export function tallyConstitutionalChallengeVotes(
  seats: readonly ChallengeVoteSeatInput[],
  target: ChallengeTargetProfile,
  votingClosed = false
): ChallengeTallyResult {
  const seatedCount = seats.length;
  const requiredVotes = seatedCount > 0 ? Math.floor(seatedCount / 2) + 1 : 0;

  if (seatedCount === 0) {
    return {
      outcome: "pending",
      requiredVotes: 0,
      tally: {
        uphold: 0,
        strikeDown: 0,
        abstain: 0,
        seatedCount: 0,
        automatedUphold: 0,
        automatedStrikeDown: 0,
      },
    };
  }

  const voteLeans: SeatedJusticeLean[] = [];
  let automatedUphold = 0;
  let automatedStrikeDown = 0;
  let resolvedCount = 0;

  for (const seat of seats) {
    let choice: ConstitutionalChallengeVoteChoice | null = null;
    if (seat.automated) {
      choice = suggestAutomatedJusticeVote(seat, target);
      if (choice === "uphold") automatedUphold += 1;
      else if (choice === "strike_down") automatedStrikeDown += 1;
      resolvedCount += 1;
    } else if (seat.playerVote) {
      choice = seat.playerVote;
      resolvedCount += 1;
    }

    if (choice === "uphold") {
      voteLeans.push({ economicLean: 1, socialLean: 1 });
    } else if (choice === "strike_down") {
      voteLeans.push({ economicLean: -1, socialLean: -1 });
    } else {
      voteLeans.push({ economicLean: 0, socialLean: 0 });
    }
  }

  const benchResult = tallyBench(voteLeans, "economic");
  const tally: ConstitutionalChallengeTally = {
    uphold: benchResult.positiveCount,
    strikeDown: benchResult.negativeCount,
    abstain: benchResult.neutralCount,
    seatedCount,
    automatedUphold,
    automatedStrikeDown,
  };

  if (tally.uphold >= requiredVotes) {
    return { outcome: "upheld", requiredVotes, tally };
  }
  if (tally.strikeDown >= requiredVotes) {
    return { outcome: "struck_down", requiredVotes, tally };
  }
  if (votingClosed || resolvedCount >= seatedCount) {
    return {
      outcome: benchResult.majoritySide === -1 ? "struck_down" : "upheld",
      requiredVotes,
      tally,
    };
  }
  return { outcome: "pending", requiredVotes, tally };
}

/**
 * Derive an ideological lean on [-5, +5] for a national PAC contribution law
 * override so NPP justices vote consistently: stricter caps and source bans
 * lean negative (regulatory); looser caps lean positive (deregulatory).
 */
export function derivePacLawChallengeLean(law: Partial<PacContributionLawSettings>): number {
  let lean = 0;
  if (law.allowCorporatePacContributions === false) lean -= 2;
  if (law.allowCampaignFundPacContributions === false) lean -= 1;
  if (law.allowPersonalPacContributions === false) lean -= 1;

  const maxAnchor = law.maxContributionAnchor ?? DEFAULT_PAC_CONTRIBUTION_LAW.maxContributionAnchor;
  if (maxAnchor < DEFAULT_PAC_CONTRIBUTION_LAW.maxContributionAnchor) {
    lean -= 1.5;
  } else if (maxAnchor > DEFAULT_PAC_CONTRIBUTION_LAW.maxContributionAnchor) {
    lean += 1.5;
  }

  if (typeof law.perCycleContributionCapAnchor === "number") {
    lean -= 1;
  }

  if (lean === 0) return -0.5;
  return Math.round(clamp(lean, -5, 5) * 100) / 100;
}

/**
 * Derive the axis and [-5, +5] lean for a governor executive order challenge
 * from the order's direction and optional axis shift snapshots.
 */
export function deriveGovernorOrderChallengeProfile(input: {
  effectDirection: 1 | -1;
  economicBefore?: number;
  economicAfter?: number;
  socialBefore?: number;
  socialAfter?: number;
  isTaxOrder?: boolean;
}): ChallengeTargetProfile {
  const econDelta =
    input.economicBefore != null && input.economicAfter != null
      ? input.economicAfter - input.economicBefore
      : 0;
  const socialDelta =
    input.socialBefore != null && input.socialAfter != null
      ? input.socialAfter - input.socialBefore
      : 0;

  if (input.isTaxOrder) {
    return {
      axis: "economic",
      targetLean: clamp(input.effectDirection * 2.5, -5, 5),
    };
  }
  if (Math.abs(socialDelta) > Math.abs(econDelta)) {
    return {
      axis: "social",
      targetLean: clamp(socialDelta !== 0 ? socialDelta : input.effectDirection * 2, -5, 5),
    };
  }
  return {
    axis: "economic",
    targetLean: clamp(econDelta !== 0 ? econDelta : input.effectDirection * 2, -5, 5),
  };
}

/** Check whether a filer is still inside the constitutional challenge cooldown window. */
export function isChallengeFilingOnCooldown(
  lastFiledTurn: number | null | undefined,
  currentTurn: number
): boolean {
  if (lastFiledTurn == null) return false;
  return currentTurn - lastFiledTurn < CONSTITUTIONAL_CHALLENGE_FILING_COOLDOWN_TURNS;
}
