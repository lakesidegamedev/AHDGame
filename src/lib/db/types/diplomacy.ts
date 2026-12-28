import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { PeaceTerm } from "@/lib/military/peaceTerm";

export const DIPLOMATIC_THREAD_INTENTS = [
  "note",
  "assurance",
  "protest",
  "ultimatum",
  "ceasefire_proposal",
  "non_aggression_pact",
  "bilateral_defense_pact",
  "sanctions_relief_offer",
  "mediation_offer",
] as const;

export type DiplomaticThreadIntent = (typeof DIPLOMATIC_THREAD_INTENTS)[number];

export const ULTIMATUM_CONSEQUENCES = [
  "embargo_all",
  "embargo_commodity",
  "raise_tariff",
  "condemn_on_wire",
  "war_escalation_warning",
] as const;

export type UltimatumConsequenceKind = (typeof ULTIMATUM_CONSEQUENCES)[number];

export interface UltimatumConsequence {
  kind: UltimatumConsequenceKind;
  /** Optional commodity for `embargo_commodity`. */
  commodity?: string;
  /** Optional duration in turns for auto-fired embargoes (default 24). */
  durationTurns?: number;
}

export type DiplomaticThreadStatus =
  "open" | "accepted" | "rejected" | "expired_fired" | "expired_closed" | "withdrawn";

export interface DiplomaticThreadReply {
  id: string;
  authorCountry: CountryId;
  authorActorId: string;
  authorName: string;
  action: "reply" | "accept" | "reject" | "withdraw";
  body: string;
  turn: number;
  createdAt: Date;
}

export interface DiplomaticThreadDoc {
  _id: ObjectId;
  fromCountry: CountryId;
  toCountry: CountryId;
  createdByActorId: string;
  createdByName: string;
  intent: DiplomaticThreadIntent;
  subject: string;
  body: string;
  status: DiplomaticThreadStatus;
  createdTurn: number;
  /** Turn deadline for pact proposals / ultimatums (required for `ultimatum`). */
  deadlineTurn: number | null;
  ultimatumConsequence: UltimatumConsequence | null;
  /** Outcome note stamped when auto-fired or resolved. */
  resolutionNote: string | null;
  resolvedTurn: number | null;
  /** Optional linked conflict or organization context. */
  conflictId?: string;
  organizationId?: string;
  replies: DiplomaticThreadReply[];
  createdAt: Date;
  updatedAt: Date;
}

export type BilateralPactKind = "non_aggression_pact" | "bilateral_defense_pact";

export interface BilateralPactDoc {
  _id: ObjectId;
  kind: BilateralPactKind;
  /** Sorted canonical pair (`countryA < countryB`). */
  countryA: CountryId;
  countryB: CountryId;
  sourceThreadId: ObjectId;
  signedTurn: number;
  expiresTurn: number;
  status: "active" | "broken" | "expired";
  brokenBy?: CountryId;
  brokenTurn?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface BilateralStandingDoc {
  _id: string; // `${countryA}:${countryB}` sorted
  countryA: CountryId;
  countryB: CountryId;
  /** Bounded [-100, +100]: negative hostile, positive warm/trusted. */
  score: number;
  ultimataFired: number;
  pactsSigned: number;
  pactsBroken: number;
  protestsCount: number;
  lendLeaseTransfers: number;
  lastUpdatedTurn: number;
  updatedAt: Date;
}

export interface DiplomaticMediationDoc {
  _id: ObjectId;
  conflictId: string;
  mediatorCountry: CountryId;
  proposedByActorId: string;
  proposedByName: string;
  sideACountry: CountryId;
  sideBCountry: CountryId;
  clauses: PeaceTerm[];
  /** The principal a demilitarisation clause binds. Set whenever that clause is present. */
  demilitarises?: CountryId;
  summary: string;
  status: "pending" | "accepted" | "rejected" | "expired";
  /** The principal that turned the package down. */
  rejectedBy?: CountryId;
  sideAAccepted: boolean;
  sideBAccepted: boolean;
  createdTurn: number;
  expiresTurn: number;
  resolvedTurn?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface LendLeaseTransferDoc {
  _id: ObjectId;
  fromCountry: CountryId;
  toCountry: CountryId;
  conflictId?: string;
  /** Value in dollars, the unit the donor chose. */
  amountAnchor: number;
  /** What left the donor's treasury, in its own currency. */
  debitedLocal: number;
  /** What the recipient received, in its own currency. */
  creditedLocal: number;
  purpose: "defense_procurement" | "materiel_support" | "expeditionary_grant";
  note: string;
  actorId: string;
  actorName: string;
  turn: number;
  createdAt: Date;
}
