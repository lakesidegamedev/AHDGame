import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";

/**
 * Pending row for a treasury action that requires two-person approval.
 *
 * Written by `POST /api/country/[code]/parties/[id]/send` and
 * `.../transfer` when the party's `transactionApprovalMode === "double"`.
 * Held open until the missing approval slot is filled (Approve flow) or
 * the proposer cancels / the row expires.
 *
 * Approver 1 (`treasurerApproval`) must be the Treasurer. Approver 2
 * (`leadershipApproval`) must be the Chair OR Vice-Chair (the latter via
 * the acting-chair helper). The proposer auto-fills whichever slot
 * matches their role.
 */
export interface PendingTreasuryTransaction {
  _id: ObjectId;
  partyId: ObjectId;
  countryId: CountryId;
  /**
   * - "send" — Send to Member (officer-initiated, party treasury → member)
   * - "transfer" — Transfer to State Party (officer-initiated)
   * - "request" — Request Funds (member-initiated, party treasury → requester)
   * - "pac": a gift to the party's own PAC (officer-initiated)
   */
  type: "send" | "transfer" | "request" | "pac";
  amount: number;
  /**
   * For type === "send": target character _id (the recipient).
   * For type === "request": the requester (= proposedBy) — recipient is
   *   the proposer themselves. Stored explicitly so the executor and
   *   audit log don't have to special-case the recipient lookup.
   */
  targetCharacterId?: ObjectId;
  /** For type === "pac": the party's PAC. */
  targetGroupId?: ObjectId;
  /** For type === "transfer": target state ID (uppercased). */
  targetStateId?: string;
  /** Optional note from the proposer. */
  note?: string;
  proposedBy: ObjectId;
  proposedAtTurn: number;
  proposedAt: Date;
  /** proposedAtTurn + PENDING_TXN_EXPIRY_TURNS */
  expiresAtTurn: number;
  /**
   * Party's `transactionApprovalMode` AT THE TIME OF PROPOSE. Pending
   * rows finish in their original mode even if the party toggles mid-
   * flight. Only meaningful for type === "request" (send/transfer only
   * create rows in "double" mode); for those, this field is also
   * "double" for consistency.
   *
   * Absent value on legacy rows is treated as "double".
   */
  approvalModeAtPropose?: "single" | "double";
  /**
   * Treasurer slot. Filled when proposer is treasurer OR when treasurer
   * clicks Approve. For type === "request" the requester NEVER fills
   * this slot, even if they hold the Treasurer seat (no auto-approvals).
   */
  treasurerApproval?: { characterId: ObjectId; approvedAt: Date };
  /**
   * Chair/VC slot. Filled when proposer is chair/VC OR when chair/VC
   * clicks Approve. VC fills this slot whether acting-as-chair or not —
   * the slot accepts both seats interchangeably. Same self-exclusion
   * for type === "request" as the treasurer slot.
   */
  leadershipApproval?: { characterId: ObjectId; approvedAt: Date };
  /**
   * Policy-backed settlements claim, pay, and stamp in one transaction.
   * Legacy rows can remain "executing" after an uncertain interruption. The approve route flips
   * open -> executing under a `status: "open"` guard, so exactly one
   * request wins it: two approvers filling the two DIFFERENT slots can
   * both see a complete row, and the slot guards cannot separate them.
   *
   * It is also the resting place for a row whose transfer completed but
   * whose "approved" stamp could not be written. That is deliberate — a
   * row left "open" with a free slot would pay out a second time, so
   * this path never falls back to "open". Such a row needs an operator
   * to confirm the transfer landed and stamp it; it is not swept by
   * `expirePendingTransactions`, which only touches open rows.
   */
  fundsApprovalThreshold?: number;
  fundsApprovalMethod?:
    "committee_vote" | "leadership" | "leadership_or_committee" | "leadership_or_vote";
  fundsPolicyApproval?: { characterId: ObjectId; approvedAt: Date };
  fundsVoteProposalId?: ObjectId;
  fundsVoteApproved?: boolean;
  fundsVoteActor?: {
    characterId: ObjectId;
    userId: string;
    username: string;
    characterName: string;
  };
  fundsVoteNeedsSettlement?: boolean;
  fundsVoteCheckedAt?: Date;
  fundsVoteExpiresAt?: Date;
  status: "open" | "executing" | "approved" | "cancelled" | "expired";
  /** Set when the row flips to "executing"; cleared if execution is refused. */
  executingAt?: Date;
  resolvedAt?: Date;
  resolvedAtTurn?: number;
}
