import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { CaseAxis } from "@/lib/courts/benchTally";

export type ConstitutionalChallengeTargetType =
  "governor_executive_order" | "pac_contribution_law" | "pac_audit";

export type ConstitutionalChallengeStatus = "pending" | "stayed" | "upheld" | "struck_down";

export type ConstitutionalChallengeVoteChoice = "uphold" | "strike_down";

export type ChallengeStandingRole =
  "party_chair" | "governor" | "congressional_leader" | "pac_head";

export interface ConstitutionalChallengeBallot {
  seatNumber: number;
  characterId: ObjectId;
  tenureId: string;
  justiceName: string;
  vote: ConstitutionalChallengeVoteChoice;
  votedAtTurn: number;
}

export interface ConstitutionalChallengeTally {
  uphold: number;
  strikeDown: number;
  abstain: number;
  seatedCount: number;
  automatedUphold: number;
  automatedStrikeDown: number;
}

/** Collection: "constitutionalChallenges" */
export interface ConstitutionalChallenge {
  _id: ObjectId;
  countryId: CountryId;
  targetType: ConstitutionalChallengeTargetType;
  /** Stringified ObjectId for an executive order or an audited PAC, or "US" for national PAC law. */
  targetId: string;
  targetTitle: string;
  targetSummary: string;
  /** State id when challenging a governor executive order. */
  stateId?: string;
  axis: CaseAxis;
  /** Bounded [-5, +5] lean of the challenged order or law for deterministic NPP justice alignment. */
  targetLean: number;
  filedByCharacterId?: ObjectId;
  /** Set instead of `filedByCharacterId` when an NPP governor filed. */
  filedByNppId?: ObjectId;
  filedByName: string;
  filedByRole: ChallengeStandingRole;
  filedAtTurn: number;
  /** Last turn for votes. Set before the measure lapses, so a ruling can still change it. */
  votingClosesAtTurn?: number;
  /** For a PAC audit: the turn regulators opened it. */
  auditTurn?: number;
  status: ConstitutionalChallengeStatus;
  /** Seated player justice ballots keyed by String(seatNumber). */
  votes: Record<string, ConstitutionalChallengeBallot>;
  tally?: ConstitutionalChallengeTally;
  decidedAtTurn?: number;
  decidedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}
