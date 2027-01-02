import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";

export type PoliticalGroupKind = "player" | "established" | "party" | "union";

export type PoliticalLedgerEntryType =
  | "contribution"
  /** Money a party or union gives its own PAC. */
  | "sponsor_gift"
  | "npp_affiliate_income"
  | "disbursement"
  | "ad_spend"
  | "sway_escrow"
  | "sway_payment"
  | "sway_refund"
  | "sway_forfeited"
  | "audit_fine"
  /** A fine handed back after the Supreme Court quashed the audit. */
  | "audit_refund";

export interface PoliticalGroup {
  _id: ObjectId;
  sourceKey: string;
  name: string;
  countryId: CountryId;
  kind: PoliticalGroupKind;
  policyArea: string;
  description?: string;
  sponsorPartyId?: string | null;
  sponsorUnionId?: ObjectId | null;
  createdByCharacterId?: ObjectId | null;
  headCharacterId?: ObjectId | null;
  treasury: number;
  actionBudget: number;
  disbursementPct: number;
  scrutiny: number;
  restrictedUntilTurn?: number | null;
  /** The audit behind the current spending freeze. A court can quash it. */
  lastAudit?: { turn: number; fineAmount: number } | null;
  unallocatedReceipts: number;
  raceSpend?: Record<string, number>;
  billSpend?: Record<string, number>;
  alignedSectorTypes?: string[];
  createdAt: Date;
  updatedAt: Date;
  lastProcessedTurn?: number;
}

export interface PoliticalGroupContribution {
  _id: ObjectId;
  groupId: ObjectId;
  countryId: CountryId;
  contributorKind: "character" | "corporation";
  contributorId: ObjectId;
  contributorName: string;
  totalContributed: number;
  lastContributionTurn: number;
  lastContributionAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface PoliticalGroupMembership {
  _id: ObjectId;
  groupId: ObjectId;
  countryId: CountryId;
  characterId: ObjectId;
  characterName: string;
  joinedTurn: number;
  joinedAt: Date;
}

export interface PoliticalGroupLedgerEntry {
  _id: ObjectId;
  groupId: ObjectId;
  countryId: CountryId;
  turn: number;
  createdAt: Date;
  type: PoliticalLedgerEntryType;
  direction: "credit" | "debit";
  amount: number;
  actorKind?: "character" | "corporation" | "npp" | "party" | "union" | "system";
  actorId?: ObjectId | string;
  actorName?: string;
  targetKind?: "character" | "npp" | "candidate" | "bill_stage" | "election";
  targetId?: ObjectId | string;
  targetName?: string;
  billId?: ObjectId;
  citedBillId?: ObjectId;
  citedBillTitle?: string;
  electionId?: ObjectId;
  candidateId?: ObjectId;
  memo?: string;
  idempotencyKey?: string;
}

export interface PoliticalGroupHeadVote {
  _id: ObjectId;
  groupId: ObjectId;
  countryId: CountryId;
  voterKind: "character" | "corporation";
  voterId: ObjectId;
  candidateCharacterId: ObjectId;
  updatedTurn: number;
  updatedAt: Date;
}

export interface PoliticalCorporationTarget {
  _id: ObjectId;
  corporationId: ObjectId;
  groupId: ObjectId;
  countryId: CountryId;
  mode: "fixed" | "percent";
  amount: number;
  percent: number;
  createdByCharacterId: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export interface PoliticalGroupRelationship {
  _id: ObjectId;
  groupId: ObjectId;
  countryId: CountryId;
  targetKind: "character" | "npp";
  targetId: ObjectId;
  score: number;
  updatedAt: Date;
}

export type SwayBallotField = "votes" | "otherChamberVotes" | "vetoOverrideVotes";

export type BillSwayOfferMode = "conditional" | "upfront";
export type BillSwayOfferDirection = "for" | "against";
export type BillSwayOfferStatus =
  "pending" | "active" | "completed" | "refunded" | "broken" | "rejected" | "expired";

export interface BillSwayOffer {
  _id: ObjectId;
  groupId: ObjectId;
  countryId: CountryId;
  billId: ObjectId;
  targetKind: "character" | "npp";
  targetId: ObjectId;
  targetName: string;
  /** The specific ballot this offer is tied to. */
  ballotField: SwayBallotField;
  ballotOfficeType?: string;
  direction: BillSwayOfferDirection;
  mode: BillSwayOfferMode;
  amount: number;
  anchorAmount: number;
  force: number;
  status: BillSwayOfferStatus;
  createdByCharacterId: ObjectId;
  createdTurn: number;
  acceptedTurn?: number | null;
  resolvedTurn?: number | null;
  resolutionNote?: string;
  idempotencyKey?: string;
  createdAt: Date;
  updatedAt: Date;
}
