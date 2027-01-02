import type { SwayBallotField } from "@/lib/db/types/politicalGroup";

export type SwayOutcome =
  | "pending"
  | "completed"
  | "broken"
  | "refunded_broken"
  | "refunded_expired"
  | "expired_unaccepted";

const BALLOT_OPEN_STATUSES: Record<SwayBallotField, ReadonlySet<string>> = {
  votes: new Set(["proposed", "active", "active_both", "cabinet_review", "override_shugiin"]),
  otherChamberVotes: new Set(["active_other", "active_both"]),
  vetoOverrideVotes: new Set(["veto_override"]),
};

export interface SwayBallotDeadlineInput {
  status: string;
  ballotField: SwayBallotField;
  votingEndsAt?: Date | string | null;
  votingEndsOnTurn?: number | null;
  otherChamberVotingEndsAt?: Date | string | null;
  otherChamberVotingEndsOnTurn?: number | null;
  overrideVotingEndsAt?: Date | string | null;
  overrideVotingEndsOnTurn?: number | null;
  currentTurn: number;
  now: Date;
}

export function isSwayBallotClosed(input: SwayBallotDeadlineInput): boolean {
  if (!BALLOT_OPEN_STATUSES[input.ballotField]?.has(input.status)) return true;
  const deadlineAt =
    input.ballotField === "otherChamberVotes"
      ? input.otherChamberVotingEndsAt
      : input.ballotField === "vetoOverrideVotes"
        ? input.overrideVotingEndsAt
        : input.votingEndsAt;
  const deadlineTurn =
    input.ballotField === "otherChamberVotes"
      ? input.otherChamberVotingEndsOnTurn
      : input.ballotField === "vetoOverrideVotes"
        ? input.overrideVotingEndsOnTurn
        : input.votingEndsOnTurn;
  if (typeof deadlineTurn === "number" && Number.isFinite(deadlineTurn)) {
    return input.currentTurn >= deadlineTurn;
  }
  if (!deadlineAt) return false;
  const ms = typeof deadlineAt === "string" ? Date.parse(deadlineAt) : deadlineAt.getTime();
  return !Number.isNaN(ms) && ms <= input.now.getTime();
}

export const SWAY_OPEN_BILL_STATUSES: ReadonlySet<string> = new Set([
  "proposed",
  "active",
  "active_both",
  "active_other",
  "veto_override",
  "override_shugiin",
  "cabinet_review",
]);

export function isBillOpenForSway(status: string): boolean {
  return SWAY_OPEN_BILL_STATUSES.has(status);
}

export function relationshipMultiplier(score: number): number {
  const normalized = Math.max(0, Math.min(100, Number.isFinite(score) ? score : 50));
  return 0.5 + normalized / 100;
}

export function swayForceForOffer(input: {
  anchorAmount: number;
  anchorsPerForcePoint: number;
  maxForce: number;
  relationshipScore: number;
  lobbySwayCapMult?: number;
}): number {
  if (
    !Number.isFinite(input.anchorAmount) ||
    input.anchorAmount <= 0 ||
    !Number.isFinite(input.anchorsPerForcePoint) ||
    input.anchorsPerForcePoint <= 0
  ) {
    return 0;
  }
  const swayMult =
    typeof input.lobbySwayCapMult === "number" && Number.isFinite(input.lobbySwayCapMult)
      ? Math.max(0.3, Math.min(1.8, input.lobbySwayCapMult))
      : 1;
  const raw = (input.anchorAmount / input.anchorsPerForcePoint) * swayMult;
  const capped = Math.min(Math.max(0, input.maxForce), raw);
  return Math.round(capped * relationshipMultiplier(input.relationshipScore) * 10) / 10;
}

export function consolidateSwayForce(
  offers: readonly { direction: "for" | "against"; force: number }[],
  whipForce: number,
  maxForce: number
): number {
  let net = 0;
  for (const offer of offers) {
    if (!Number.isFinite(offer.force) || offer.force <= 0) continue;
    net += offer.direction === "for" ? offer.force : -offer.force;
  }
  const cap = Number.isFinite(maxForce) && maxForce > 0 ? maxForce : 0;
  let force = Math.max(-cap, Math.min(cap, net));
  if (force !== 0 && Number.isFinite(whipForce)) {
    const sameDirection = Math.sign(whipForce) === Math.sign(force);
    if (!sameDirection && whipForce !== 0) {
      const resistance = Math.min(0.5, Math.abs(whipForce) / 200);
      force *= 1 - resistance;
    }
  }
  return Math.round(force * 10) / 10;
}

export function classifySwayOutcome(input: {
  mode: "conditional" | "upfront";
  direction: "for" | "against";
  status: "pending" | "active" | "completed" | "refunded" | "broken" | "rejected" | "expired";
  vote: "for" | "against" | "abstain" | null | undefined;
  ballotClosed: boolean;
}): SwayOutcome {
  if (input.status === "pending") {
    return input.ballotClosed ? "expired_unaccepted" : "pending";
  }
  if (input.status !== "active") return "pending";
  if (!input.ballotClosed) return "pending";
  if (input.vote) {
    if (input.vote === input.direction) return "completed";
    return input.mode === "conditional" ? "refunded_broken" : "broken";
  }
  return input.mode === "conditional" ? "refunded_expired" : "completed";
}

export const classificationForOffer = classifySwayOutcome;

export function relationshipAfterSwayOutcome(
  current: number,
  outcome: SwayOutcome,
  rules: {
    relationshipDefault: number;
    relationshipBreakPenalty: number;
    relationshipConditionalFailPenalty: number;
    relationshipCompleteBonus: number;
  }
): number {
  const base = Number.isFinite(current) ? current : rules.relationshipDefault;
  if (outcome === "completed") {
    return Math.min(100, base + rules.relationshipCompleteBonus);
  }
  if (outcome === "broken") {
    return Math.max(0, base - rules.relationshipBreakPenalty);
  }
  if (outcome === "refunded_broken") {
    return Math.max(0, base - rules.relationshipConditionalFailPenalty);
  }
  return Math.max(0, Math.min(100, base));
}

export function relationshipBlocksOffer(score: number, rules: { relationshipMinForOffer: number }) {
  const normalized = Number.isFinite(score) ? score : 50;
  return normalized < rules.relationshipMinForOffer;
}
