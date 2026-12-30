import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";

export const ORG_ACTION_KINDS = [
  "peacekeeping_mission",
  "arms_embargo",
  "financial_sanctions",
  "ceasefire_demand",
  "joint_exercise",
  "suspend_member",
  "expel_member",
] as const;

export type OrgActionKind = (typeof ORG_ACTION_KINDS)[number];

export type OrgComplianceStage =
  "compliant" | "infringement_notice" | "aid_freeze" | "voting_suspended" | "expulsion_eligible";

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
  stage: OrgComplianceStage;
  strikes: number;
  reasons: string[];
  waiverUntilTurn: number | null;
  updatedTurn: number;
  updatedAt: Date;
}
