import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";

/** Axes a position shift can be proposed on. Both are read by the engines. */
export type PositionShiftAxis = "economic" | "social";

/**
 * Retired axes, written by older seeds, charters and shift UI but never read
 * by gameplay. Retained only so historical proposals stay describable and
 * renderable.
 */
export type RetiredPositionShiftAxis = "foreignPolicy" | "culture";

export interface CommitteeProposalVote {
  voterId: ObjectId;
  vote: "yes" | "no";
  votedAt: Date;
  audit?: { userId: string; username: string; characterName: string };
}

export interface CommitteeProposal {
  _id: ObjectId;
  type:
    | "rename"
    | "positionShift"
    | "merge"
    | "electionMethod"
    | "electionDuration"
    | "removeOfficeHolder"
    | "transactionApprovalMode"
    | "fundsApprovalPolicy"
    | "fundsTransactionVote"
    | "campaignerAppointment"
    | "interimChairAppointment"
    | "expelMember"
    | "unbanMember";
  status: "open" | "passed" | "rejected" | "expired";
  /** Always the proposing party's ObjectId */
  partyId: ObjectId;
  countryId: CountryId;
  /** characterId of the member who created the proposal */
  proposedBy: ObjectId;
  createdAtTurn: number;
  /** createdAtTurn + 24 */
  expiresAtTurn: number;
  resolvedAtTurn?: number;
  /** Resolution claim. An open claimed record requires operator reconciliation. */
  resolutionInProgressAt?: Date;
  /** Error text recorded when a claimed resolution threw partway through. */
  resolutionError?: string;
  createdAt: Date;
  updatedAt: Date;

  /** Populated for type === "rename" */
  rename?: { newName: string; newAbbreviation: string };
  /**
   * Populated for type === "positionShift".
   *
   * Only `economic | social` can be proposed — those are the axes the
   * engines actually read. A 2026-05-22 redesign also offered
   * `foreignPolicy` and `culture`, but nothing ever consumed them, so
   * they were retired. Rows created before that retirement
   * still carry the old values, so the stored type stays wide enough to
   * describe them honestly; creation is narrowed by the zod schema and
   * `applyPositionShiftEffect` refuses them. Each axis has its own
   * 336-turn cooldown via `PoliticalParty.positionShiftCooldowns`.
   */
  positionShift?: {
    axis: PositionShiftAxis | RetiredPositionShiftAxis;
    direction: 1 | -1;
  };
  /** Populated for type === "merge" */
  merge?: { targetPartyId: ObjectId };
  /** Populated for type === "electionMethod" */
  electionMethod?: { method: "party" | "committee" | "influence" };
  /** Populated for type === "electionDuration" */
  electionDuration?: { durationTurns: number; leadershipOnly?: boolean };
  /**
   * Populated for type === "removeOfficeHolder".
   *
   * Vacates a specific elected seat on the party. The chair-appointed
   * `treasurer` slot is also removable here: a treasurer who wins their seat
   * unopposed cannot otherwise be dislodged, so the committee can vacate it and
   * force a re-appointment or fresh election.
   *
   * `campaigner` pulls the target from `campaignerIds`. Campaigners are
   * chair-nominated but committee-confirmed, so the committee can strip the
   * seat without the chair's consent; the chair can also fire one instantly via
   * the campaigners route.
   *
   * The target is excluded from the voter set (you can't vote on your own
   * removal). The effect handler clears `chairId` / `viceChairId` to null, or
   * pulls the target from `committeeIds`. No auto-promotion follows; the VC
   * inherits chair authority via the acting-chair helper.
   */
  removeOfficeHolder?: {
    role: "chair" | "viceChair" | "treasurer" | "committeeMember" | "campaigner";
    targetCharacterId: ObjectId;
  };
  /**
   * Populated for type === "campaignerAppointment".
   *
   * Chair nominates a party member for a Campaigner seat; the National
   * Committee confirms. On pass the target is added to
   * `PoliticalParty.campaignerIds` (membership and the
   * `MAX_NATIONAL_CAMPAIGNERS` cap are re-checked at resolution, so a
   * nomination that passes late can still no-op).
   *
   * The nominee is excluded from the voter set — you don't confirm
   * yourself. Unlike every other proposal type, several may be open at
   * once (one per nominee) and no cooldown is set on pass; the chair
   * has to be able to fill vacated slots immediately.
   */
  campaignerAppointment?: { targetCharacterId: ObjectId };
  interimChairAppointment?: {
    targetCharacterId: ObjectId;
    vacancyId: ObjectId;
    electionId: ObjectId;
  };
  /**
   * Populated for type === "transactionApprovalMode".
   *
   * Toggles `PoliticalParty.transactionApprovalMode` between "single"
   * (auto-approve on propose, immediate execute) and "double"
   * (Treasurer + Chair/VC approval workflow via
   * `pendingTreasuryTransactions`). The currently-active mode is
   * disallowed in the proposal modal — only the opposite mode is
   * selectable.
   */
  transactionApprovalMode?: { mode: "single" | "double" };
  fundsApprovalPolicy?: {
    scope: "request" | "send";
    policy: {
      threshold: number;
      method: "committee_vote" | "leadership" | "leadership_or_committee" | "leadership_or_vote";
    } | null;
  };
  fundsTransactionVote?: { transactionId: ObjectId; amount: number; targetCharacterId: ObjectId };
  /**
   * Populated for type === "expelMember". Expels a regular member from the
   * party and places a permanent rejoin ban until revoked by Chair or committee.
   */
  expelMember?: { targetCharacterId: ObjectId; reason?: string };
  /**
   * Populated for type === "unbanMember". Lifts a permanent expulsion ban on
   * this party so the target character may rejoin.
   */
  unbanMember?: { targetCharacterId: ObjectId };

  /** Proposing committee votes — used by all proposal types */
  proposingVotes: CommitteeProposalVote[];
  /** Target committee votes — merge proposals only */
  targetVotes?: CommitteeProposalVote[];
}
