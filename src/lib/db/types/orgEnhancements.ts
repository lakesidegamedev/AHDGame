import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";

/** Statements a member can make in an organisation's name straight away. */
export const ORG_ACTION_KINDS = [
  "peacekeeping_mission",
  "ceasefire_demand",
  "joint_exercise",
] as const;

/** Measures with real effects on another country, so the members vote on them. */
export const ORG_VOTED_ACTION_KINDS = [
  "arms_embargo",
  "financial_sanctions",
  "suspend_member",
] as const;

export type OrgActionKind = (typeof ORG_ACTION_KINDS)[number];
export type OrgVotedActionKind = (typeof ORG_VOTED_ACTION_KINDS)[number];

export function isVotedOrgAction(kind: string): kind is OrgVotedActionKind {
  return (ORG_VOTED_ACTION_KINDS as readonly string[]).includes(kind);
}

export interface OrgVoteSpeechDoc {
  _id: ObjectId;
  organizationId: string;
  ballotId: string;
  countryId: CountryId;
  speakerActorId: string;
  speakerName: string;
  stance: "yes" | "no" | "abstain" | "veto";
  speech: string;
  isHardVeto: boolean;
  turn: number;
  createdAt: Date;
}

export interface OrgAmendmentDoc {
  _id: ObjectId;
  organizationId: string;
  parentBallotId: string;
  proposedByCountry: CountryId;
  actorId: string;
  actorName: string;
  changeKind: "narrow_scope" | "adjust_duration" | "soften_to_talks" | "increase_enforcement";
  summary: string;
  status: "pending" | "adopted" | "rejected";
  turn: number;
  createdAt: Date;
}

export interface OrgSummitDoc {
  _id: ObjectId;
  organizationId: string;
  hostCountry: CountryId;
  theme: "security" | "trade" | "climate_ai" | "emergency_crisis";
  title: string;
  communique: string;
  attendees: CountryId[];
  actorId: string;
  actorName: string;
  turn: number;
  createdAt: Date;
}

export interface OrgActionRecordDoc {
  _id: ObjectId;
  organizationId: string;
  kind: OrgActionKind;
  proposedByCountry: CountryId;
  targetCountryId?: CountryId;
  conflictId?: string;
  title: string;
  rationale: string;
  durationTurns: number;
  expiresTurn: number | null;
  status: "active" | "lifted" | "expired";
  actorId: string;
  actorName: string;
  turn: number;
  createdAt: Date;
}

export interface OrgComplianceDoc {
  _id: string; // `${orgId}:${countryId}`
  organizationId: string;
  countryId: CountryId;
  stage: "voting_suspended";
  reason: string;
  /** Turn the member gets its vote back. */
  untilTurn: number;
  updatedTurn: number;
  updatedAt: Date;
}
