import type { ObjectId } from "mongodb";

export type InfluenceType =
  | "boost_favorability"
  | "boost_influence"
  | "boost_loyalty"
  | "reduce_stubbornness"
  | "relocate_state"
  | "endorse_candidate"
  | "withdraw_election"
  | "oppose_candidate"
  | "support_leadership";

export type InfluenceOutcome = "success" | "failure" | "backfire";

export interface NPPInfluenceAttempt {
  publicElectionPosition?: {
    electionId: ObjectId;
    candidateId: ObjectId;
    candidateName: string;
    nppName: string;
    stance: "support" | "oppose";
  };
  _id: ObjectId;
  characterId: ObjectId;
  nppId: ObjectId;
  influenceType: InfluenceType;
  actionCost: number;
  fundCost: number;
  context: {
    electionId?: ObjectId;
    candidateId?: ObjectId;
    targetStateId?: string;
    candidateName?: string;
  };
  calculation: {
    baseChance: number;
    stubbornnessPenalty: number;
    partyBonus: number;
    politicalInfluenceBonus: number;
    favorabilityBonus: number;
    fundBonus: number;
    relationshipBonus: number;
    finalChance: number;
    roll: number;
  };
  outcome: InfluenceOutcome;
  resultMessage: string;
  turn: number;
  partyInfluence?: {
    type: "state" | "national";
    partyId: string;
    stateId: string;
  };
  createdAt: Date;
}

export type NppDealAskKind = "bill_vote" | "endorsement" | "primary_withdraw";
export type NppDealOfferKind =
  "future_bill_support" | "regional_support" | "sector_policy" | "cabinet_consideration";

export interface NppPoliticalDeal {
  id: string;
  askKind: NppDealAskKind;
  /** Target billId (for bill_vote) or electionId/candidacyId (for endorsement/withdraw). */
  askTargetId: string;
  /** Direction requested on bill_vote ("for" or "against"). */
  askDirection?: "for" | "against";
  askLabel: string;
  offerKind: NppDealOfferKind;
  /** Optional policy domain or sector tied to the player's promise. */
  offerDomain?: string;
  offerLabel: string;
  createdTurn: number;
  /** Creation timestamp for fulfillment verification. */
  createdAt?: Date;
  deadlineTurn: number;
  /** Whether the NPP has already delivered its half of the bargain. */
  nppDelivered: boolean;
  /** Whether the player has delivered their half of the bargain. */
  playerDelivered: boolean;
  status: "active" | "kept" | "broken" | "expired";
}

export interface NPPRelationship {
  _id: string;
  characterId: ObjectId;
  nppId: ObjectId;
  relationshipScore: number;
  totalAttempts: number;
  successfulAttempts: number;
  lastAttemptTurn: number;
  /** NPP engine 7: at most one active reciprocal deal per (character, NPP) pair. */
  activeDeal?: NppPoliticalDeal | null;
  /** Last turn a reciprocal deal with this NPP settled (enforces per-NPP cooldown). */
  lastDealSettledTurn?: number;
  /** Cumulative reciprocal deals honored by this player with this NPP. */
  dealsKept?: number;
  /** Cumulative reciprocal deals broken by this player with this NPP. */
  dealsBroken?: number;
  createdAt: Date;
  updatedAt: Date;
}

export type NPPEndorsementSource = "organic" | "arranged";
export type NPPEndorsementPhase = "primary" | "general";
export type NPPEndorsementWithdrawalReason =
  | "switched"
  | "candidate_inactive"
  | "election_ended"
  | "relevance_lost"
  | "country_mismatch"
  | "score_drop"
  | "manual_only";

export interface NPPEndorsement {
  _id: ObjectId;
  nppId: ObjectId;
  nppName: string;
  electionId: ObjectId;
  candidateId: ObjectId;
  candidateName: string;
  candidateIsNPP: boolean;
  source?: NPPEndorsementSource;
  arrangedBy?: ObjectId;
  arrangedByParty?: string;
  score?: number;
  candidateCountAtDecision?: number;
  electionPhaseAtDecision?: NPPEndorsementPhase;
  lastEvaluatedTurn?: number;
  reevaluateAfterTurn?: number;
  isActive: boolean;
  createdAt: Date;
  withdrawnAt?: Date;
  withdrawnReason?: NPPEndorsementWithdrawalReason;
}

export interface PlayerEndorsement {
  _id: ObjectId;
  characterId: ObjectId;
  characterName: string;
  electionId: ObjectId;
  candidateId: ObjectId;
  candidateName: string;
  isActive: boolean;
  createdAt: Date;
  withdrawnAt?: Date;
}
