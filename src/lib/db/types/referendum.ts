import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { ExitNegotiationState } from "@/lib/referendum/rules/exitNegotiation";
import type { SovereigntyCrisisState } from "@/lib/referendum/rules/sovereigntyCrisis";

export type ReferendumStatus =
  | "requested"
  | "declined"
  | "granted"
  | "campaigning"
  | "polling"
  | "negotiating"
  | "actuating"
  | "crisis"
  | "completed"
  | "settled"
  | "cancelled";

export type ReferendumKind = "independence" | "reunification" | "peace_agreement";

/** One declared party stance in a referendum (Sub-project D). Independent of
 *  campaign spend — a public position, not a poll mover. */
export interface ReferendumPartyPosition {
  /** sequentialId-string of the declaring party. */
  partyId: string;
  side: "yes" | "no";
  declaredByCharacterId: ObjectId;
  declaredTurn: number;
}

/**
 * One document per active/historical independence/reunification referendum.
 * Scoped to a UK devolved region (SCO/WAL/NIR). Collection: "referendums".
 * Lifecycle is driven by `processReferendumLifecycle` each turn; see
 * `docs/superpowers/specs/independence-process-design.md` for the state machine.
 */
export interface Referendum {
  _id?: ObjectId;
  /** The country the region currently belongs to ("UK"). */
  countryId: CountryId;
  /** "SCO" | "WAL" | "NIR". */
  regionId: string;
  kind: ReferendumKind;
  /** null = secession (new country); "IE" = NIR reunification (transfer). */
  targetCountryId: CountryId | null;
  status: ReferendumStatus;
  /** Exact legislative text authorized for a peace vote; immutable after opening.
   * Additive and optional so existing territorial referendums need no migration. */
  peaceAgreement?: {
    conflictKey: "northern_ireland";
    agreementKey: string;
  };

  requestedTurn: number;
  /** Turn the PM granted the referendum (opening the campaign). */
  grantedTurn: number | null;
  campaignOpenTurn: number | null;
  campaignCloseTurn: number | null;

  /**
   * Denormalized current Yes share (0–100) for display, refreshed best-effort
   * each campaigning turn and on each ground-game spend. NOT authoritative: the
   * value the vote resolves on is always recomputed from the cohort model via
   * `referendumYesShare` (see resolveYesShare.ts), so a raced display update
   * cannot change the outcome.
   */
  yesShare: number;
  /** Immutable campaign baseline (independenceDesire when the referendum opened).
   *  The cohort baseline is re-centered to it, and it is the fallback Yes share
   *  for any referendum without a cohort baseline. */
  campaignBaseYesShare: number;
  /** Legacy uniform PS-spend ledger (per side). Dormant since ground game became
   *  the sole spend channel — no longer written, but still folded in as a uniform
   *  lean shift by `referendumYesShare` for any pre-cutover referendum. */
  campaignSpendUnits: { yes: number; no: number };

  /** Turn the parliamentary consent voting period ends; assent delays may follow.
   *  Set when a referendum passes into `actuating`; null otherwise. */
  conversionDeadlineTurn: number | null;
  /** Conversion/block serialization counter; runtime referendums reset together. */
  conversionRevision?: number;
  /** Parliamentary consent for a territorial change. Westminster is always
   *  required. The Dáil bill is present only when Ireland was already open to
   *  players when a reunification referendum passed. */
  westminsterBillId: ObjectId | null;
  dailBillId: ObjectId | null;
  /** Set once each consent bill's vote outcome has been posted to Discord, so
   *  the per-turn lifecycle announces each Commons/Dáil result only once. */
  westminsterBillAnnounced?: boolean;
  dailBillAnnounced?: boolean;

  /** Per-turn canonical Yes-share readings across the campaign window, oldest
   *  first. Seeded at campaign open, appended each campaigning turn, and read by
   *  the tracking-poll chart, hub sparkline, and momentum indicator. */
  pollHistory?: { turn: number; yesShare: number }[];

  /** Public party stances declared by Chairs/Vice during the campaign. One
   *  entry per party; declaring replaces, withdrawing removes. */
  partyPositions?: ReferendumPartyPosition[];

  /** Per-cohort snapshot taken at campaign open; the cohort model's fixed
   *  baseline (Sub-project C). yesShare is the turnout-weighted aggregate. */
  cohortBaseline?: { groupId: string; share: number; turnout: number; yesLean: number }[];
  /** Accumulated ground-game effects per cohort, stored as RAW signed units; the
   *  per-cohort soft cap (tanh) is applied at read time by `aggregateYesShare`. */
  cohortModifiers?: { groupId: string; turnoutMod: number; leanMod: number }[];
  /** Ground-game spend ledger per cohort (audit + UI). */
  groundGameUnits?: {
    groupId: string;
    mobilizeUnits: number;
    persuadeYes: number;
    persuadeNo: number;
  }[];

  result: {
    finalYesShare: number;
    turnout: number;
    passed: boolean;
    resolvedTurn: number;
  } | null;

  /** Set on decline/settled — gates the next request via the eligibility check. */
  cooldownReadyAtTurn: number | null;
  /** Optional statutory supermajority/turnout bars requested at grant time. */
  yesThresholdPct?: number;
  turnoutThresholdPct?: number;
  /** When true, a Yes vote enters bilateral exit negotiation and failed consent opens a crisis. */
  negotiationEnabled?: boolean;
  /** Bilateral Articles of Separation negotiation state. */
  exitNegotiation?: ExitNegotiationState;
  /** Post-rejection or deadlock constitutional crisis state. */
  sovereigntyCrisis?: SovereigntyCrisisState;

  createdAt: Date;
  updatedAt: Date;
}
