import type { NPP, NppMemoryEvent } from "@/lib/db/types/npp";
import type {
  NppDealAskKind,
  NppDealOfferKind,
  NppPoliticalDeal,
} from "@/lib/db/types/nppInfluence";
import { memoryAffinityForActor } from "./politicalMemory";

/** Anti-abuse cap on simultaneous active reciprocal deals per player. */
export const MAX_ACTIVE_DEALS_PER_PLAYER = 3;

/** Default turn window before an unfulfilled promise breaks. */
export const DEFAULT_DEAL_DEADLINE_TURNS = 36;

/** Per-NPP cooldown in turns after a deal settles before negotiating another. */
export const DEAL_COOLDOWN_TURNS = 24;

/** Action-point cost to propose a deal (prevents spam probing). */
export const DEAL_PROPOSE_ACTION_COST = 1;

/** Action-point cost to execute a non-bill/non-cabinet backing commitment. */
export const DEAL_FULFILL_ACTION_COST = 2;

/** Signed cross-pressure vote commitment force when an NPP has an active bill_vote deal. */
export const DEAL_BILL_VOTE_FORCE = 75;

/** Base willingness value of each player offer type. */
const OFFER_BASE_VALUE: Record<NppDealOfferKind, number> = {
  future_bill_support: 26,
  regional_support: 24,
  sector_policy: 28,
  cabinet_consideration: 34,
};

/** Base political cost of each ask type before ideology/district pain. */
const ASK_BASE_COST: Record<NppDealAskKind, number> = {
  bill_vote: 20,
  endorsement: 28,
  primary_withdraw: 44,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Player-wide deal reliability modifier [-35, +15] from historical kept/broken deals.
 * Breaking promises carries roughly 2.5x the weight of keeping them so players
 * cannot abuse deals with one NPP and freely pivot to another.
 */
export function computePlayerDealReliability(keptCount: number, brokenCount: number): number {
  const kept = Math.max(0, keptCount);
  const broken = Math.max(0, brokenCount);
  return clamp(kept * 3 - broken * 10, -35, 15);
}

export interface DealEvaluationInput {
  npp: Pick<NPP, "party" | "personality" | "politicalMemory">;
  characterId: string;
  askKind: NppDealAskKind;
  offerKind: NppDealOfferKind;
  /** Positive ideology/district pain the ask inflicts on this NPP (0..100). */
  ideologyPain: number;
  /** True when the offered policy/sector directly aligns with the NPP's holdings or state. */
  offerMatchesInterest: boolean;
  relationshipScore: number;
  playerReliability: number;
  currentTurn: number;
  /** Whether the NPP is a defending incumbent (refuses primary_withdraw deals). */
  isDefendingIncumbent?: boolean;
}

export interface DealEvaluationResult {
  accepted: boolean;
  score: number;
  reason: string;
}

/**
 * Deterministic quid pro quo deal evaluation (NPP engine 7).
 * Guarded against meeting-spam: personal relationship helps, but extreme
 * ideological betrayal or a history of broken promises still triggers refusal.
 */
export function evaluateDealOffer(input: DealEvaluationInput): DealEvaluationResult {
  if (input.askKind === "primary_withdraw" && input.isDefendingIncumbent) {
    return {
      accepted: false,
      score: -100,
      reason: "An incumbent will not trade away their own seat in a primary.",
    };
  }

  const stubbornness = clamp(input.npp.personality?.stubbornness ?? 50, 0, 100);
  const ambition = clamp(input.npp.personality?.ambition ?? 50, 0, 100);
  const relScore = clamp(input.relationshipScore, -100, 100);
  const memAffinity = memoryAffinityForActor(
    input.npp.politicalMemory,
    "character",
    input.characterId,
    input.currentTurn
  );

  // Hard rejection floor: deep broken-promise grudge or active hostility blocks deals.
  if (memAffinity <= -20 || relScore <= -40) {
    return {
      accepted: false,
      score: -50,
      reason: "Past grievances make this politician refuse to deal with you.",
    };
  }

  let offerValue = OFFER_BASE_VALUE[input.offerKind];
  if (input.offerMatchesInterest) offerValue += 12;
  if (input.offerKind === "cabinet_consideration") {
    offerValue += Math.round((ambition - 50) * 0.25);
  }

  const askCost =
    ASK_BASE_COST[input.askKind] +
    Math.round(clamp(input.ideologyPain, 0, 100) * 0.65) +
    Math.round((stubbornness - 50) * 0.2);

  // Relationship is bounded so Private Meeting spam alone cannot buy an extreme ideological flip.
  const trustBonus = Math.round(clamp(relScore * 0.22, -15, 16) + memAffinity * 0.6);
  const score = Math.round(offerValue + trustBonus + input.playerReliability - askCost);

  if (score >= 0) {
    return {
      accepted: true,
      score,
      reason: "Accepted the deal and will hold you to your end of the bargain.",
    };
  }
  if (input.playerReliability <= -10) {
    return {
      accepted: false,
      score,
      reason: "Declined: your record of broken promises makes this deal too risky.",
    };
  }
  if (input.ideologyPain >= 55) {
    return {
      accepted: false,
      score,
      reason: "Declined: the vote clashes too sharply with their ideology and home state.",
    };
  }
  return {
    accepted: false,
    score,
    reason: "Declined: the offer is not strong enough to justify the political cost.",
  };
}

/**
 * Signed vote force applied during bill voting when an NPP has an active
 * accepted bill_vote deal for this bill.
 */
export function dealVoteForceForBill(
  deal: NppPoliticalDeal | null | undefined,
  billId: string
): number {
  if (!deal || deal.status !== "active") return 0;
  if (deal.askKind !== "bill_vote" || deal.askTargetId !== billId) return 0;
  return deal.askDirection === "against" ? -DEAL_BILL_VOTE_FORCE : DEAL_BILL_VOTE_FORCE;
}

export interface DealSettlementResult {
  nextStatus: "kept" | "broken" | "expired";
  relationshipDelta: number;
  memoryEvent: NppMemoryEvent | null;
}

/**
 * Resolve an active deal once the player delivers or the deadline passes.
 */
export function evaluateDealSettlement(args: {
  deal: NppPoliticalDeal;
  characterId: string;
  currentTurn: number;
  playerHonored: boolean;
}): DealSettlementResult {
  // If the NPP never delivered its half (e.g. bill died or NPP voted the other way),
  // expire cleanly: the player is neither rewarded for self-certifying nor punished.
  if (!args.deal.nppDelivered) {
    return {
      nextStatus: "expired",
      relationshipDelta: 0,
      memoryEvent: null,
    };
  }

  if (args.playerHonored) {
    return {
      nextStatus: "kept",
      relationshipDelta: 12,
      memoryEvent: {
        kind: "deal_kept",
        actorKind: "character",
        actorId: args.characterId,
        weight: 16,
        turn: args.currentTurn,
        summary: `Honored political deal: ${args.deal.offerLabel}`.slice(0, 140),
      },
    };
  }

  return {
    nextStatus: "broken",
    relationshipDelta: -24,
    memoryEvent: {
      kind: "deal_broken",
      actorKind: "character",
      actorId: args.characterId,
      weight: -26,
      turn: args.currentTurn,
      summary: `Broke political promise: ${args.deal.offerLabel}`.slice(0, 140),
    },
  };
}
