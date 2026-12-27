import { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { ReshuffleRecord } from "@/lib/countries/uk/cabinet/reshuffleLimit";
import type { WhippedFromVoteMap } from "./legislation";
import type { GoverningAgenda } from "@/lib/nppAutonomy/governingAgenda";
import type { PersistedCommandStance, PersistedFiscalStance } from "@/lib/nppAutonomy/fiscalStance";
import type { GoverningGoalState } from "@/lib/nppAutonomy/v5/rules/governingGoals";
import type { PersistedReshuffleGuardState } from "@/lib/nppAutonomy/rules/reshuffleGuard";
import type { MandateDomains } from "@/lib/nppAutonomy/rules/electoralMandate";
import type { CoalitionRefusal } from "@/lib/government/rules/coalitionRefusals";
import type { CaretakerState } from "@/lib/elections/rules/caretaker";
import type { SuccessionFill } from "@/lib/elections/rules/executiveSuccession";

// --- GovernmentFormation ---

export type GovernmentFormationStatus = "pending" | "formed" | "collapsed";
export type GovernmentFormationType = "majority" | "coalition" | "minority" | "admin";

export type CoalitionPactKind = "coalition" | "confidence_and_supply";
export type CoalitionPactStatus = "pending_signatures" | "active" | "strained" | "broken";

export interface CoalitionPactBreach {
  id: string;
  kind: "policy_red_line" | "cabinet_quota" | "partner_withdrawal" | "pm_withdrawal";
  partyId: string;
  turn: number;
  summary: string;
  billId?: string;
  policyDomain?: string;
}

export interface CoalitionPact {
  id: string;
  partnerPartyIds: string[];
  acceptedByPartyIds?: string[];
  kind: CoalitionPactKind;
  promisedCabinetSeatsByParty: Record<string, number>;
  redLineDomains: string[];
  signedAtTurn: number;
  status: CoalitionPactStatus;
  brokenBy?: "pm" | "partner" | null;
  breaches: CoalitionPactBreach[];
}

export interface PersistedElectoralMandate {
  /** Party sequential id the mandate belongs to. */
  partyId: string;
  /** Which party sources contributed. */
  sources: Array<"platform" | "manifesto">;
  domains: MandateDomains;
  strength: number;
  computedTurn: number;
}

export interface GovernmentFormation {
  directiveRevision?: number;
  billConfidenceRevision?: number;
  omnibusDelegationRevision?: number;
  /** Serializes native Hungarian mandate changes with a new chamber handover. */
  hu1991MandateGeneration?: number;
  /** Worst PM-incurred coalition pact snap-election penalty in this government term. */
  worstPactPenaltyInTerm?: number;
  _id: string; // "UK"
  countryId: CountryId;
  cycle: number;

  // Status
  status: GovernmentFormationStatus;
  formationType: GovernmentFormationType | null;
  lostMajority: boolean;

  // Executive — player character PM (null when the head of government is an NPP).
  pmCharacterId: ObjectId | null;
  /**
   * NPP head of government, set when an autonomous NPP PM is seated in a
   * disabled/econ-only country (SP3). Parallel to pmCharacterId; exactly one of
   * the two is non-null for a formed government. The player path never sets it.
   */
  pmNppId?: ObjectId | null;
  pmName: string | null;

  // Parliamentary support
  governingPartyId: string | null; // party of the sitting executive; presumptive largest party while pending
  coalitionId: number | null; // coalition sequentialId if formed via coalition
  coalitionPartyIds: string[] | null;
  /**
   * Coalition refusals in force, seeded from the preset's authored list the
   * first time the country is processed. Absent when nothing was authored.
   */
  coalitionRefusals?: CoalitionRefusal[];
  /**
   * The lower-chamber election the refusals were last advanced past, and the
   * seats by party abbreviation it left, so the next election can tell who lost.
   */
  coalitionRefusalElection?: { key: string; seats: Record<string, number> } | null;
  /** Explicit parliamentary tolerance, distinct from cabinet support. */
  confidenceAbstentionPartyIds?: string[]; // party sequentialIds in supporting coalition
  /** Optional binding coalition or confidence-and-supply pact for parliamentary governments. */
  coalitionPact?: CoalitionPact | null;
  totalSeatsSupporting: number;
  majorityThreshold: number; // 326 for UK

  // Seat snapshot — updated every turn
  seatsByParty: Record<string, number>;
  totalSeats: number; // 650 for UK

  // Active vote — only one at a time
  activeVoteId: ObjectId | null;
  /** Short-lived route lock so duplicate PM nominations cannot race into parallel active votes. */
  pmAppointmentNominationLockId?: ObjectId | null;
  /** Transaction fence for member-filed PM nominations. */
  pmAppointmentNominationRevision?: number;
  /** Expiry for the PM nomination route lock; stale locks are recovered automatically. */
  pmAppointmentNominationLockExpiresAt?: Date | null;

  // Timeline
  formedAt: Date | null;
  formedTurn: number | null;
  collapsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;

  /** Shared government-confidence gauge for parliamentary executive systems. */
  confidenceGauge?: number;
  confidenceGaugeUpdatedAt?: Date;
  /** Start turn of the last completed lower-chamber snap granted the 50-point reset. World-local. */
  confidenceSnapStartTurn?: number;
  /** Bounded history for the executive confidence trend chart. */
  confidenceGaugeHistory?: GovernmentConfidencePoint[];

  // Additive record of once-per-parliament-per-government reshuffle tokens, read by `canReshuffle`. Entries are told apart by id since election-reset and vacate paths only $set specific fields.
  reshuffleLog?: ReshuffleRecord[];

  // Snap election tracking — applies to any parliamentary country
  // (resets on PM appointment).
  /** Number of snap elections used by the current PM. */
  snapElectionsUsed?: number;
  /** Turn number of the last snap election. Null if none triggered this appointment. */
  lastSnapElectionTurn?: number | null;
  /** Confirmed prime minister before any later vacancy, tied to that parliament's cycle. */
  primeMinisterMandate?: { incumbent: string; cycle: number };
  /** A mid-term change has triggered the statutory election requirement. */
  pmSuccessionElectionRequired?: boolean;

  // PM vacancy deadline — set when status transitions to "pending".
  // When currentTurn >= pmVacancyDeadlineTurn and no PM has been seated,
  // the turn processor triggers an auto-snap. Cleared when a PM is seated.
  /** Turn at which an auto-snap will fire if the vacancy is unfilled. */
  pmVacancyDeadlineTurn?: number | null;

  /**
   * NPP Autonomy V1+: the seated NPP head of state in a presidential country.
   * Parallel to `pmNppId` (parliamentary head of government); set by
   * `appointNppPresident`. The player path never sets it.
   */
  presidentNppId?: ObjectId | null;
  presidentCharacterId?: ObjectId | null;
  presidentName?: string | null;

  /**
   * Legislature-appointed ceremonial head of state (RU Chairman of the
   * Presidium — config.headOfStateSelection === "legislatureAppointment").
   * Exactly one of hosCharacterId/hosNppId is non-null when seated; the
   * seeded D5 start links the NPC Chairman via hosNppId. CN's partyChairSync
   * President never writes these.
   */
  hosCharacterId?: ObjectId | null;
  hosNppId?: ObjectId | null;
  hosName?: string | null;

  /**
   * NPP Autonomy V1.2: the governing party's persisted, ranked policy agenda —
   * the multi-turn intent every downstream autonomous lever (bill sponsorship,
   * ministerial governance, fiscal stance) reads from. Recomputed once per
   * cycle by `processNppGovernment`. Absent until the governing brain runs.
   */
  governingAgenda?: GoverningAgenda | null;

  /**
   * NPP Autonomy V1.6: the government's persisted fiscal posture (expansionary /
   * neutral / austere), derived from the agenda + macro position. Biases the
   * tax/spending bills the government sponsors. Recomputed with the agenda.
   */
  fiscalStance?: PersistedFiscalStance | null;

  /**
   * The governing party's electoral mandate: bounded domain emphasis
   * derived from its locked manifesto pledges and platform, scaled by its
   * chamber share. Recomputed with the agenda and fed into it, so an
   * autonomous government's priorities follow what its party won on.
   */
  electoralMandate?: PersistedElectoralMandate | null;

  /**
   * Planned-economy command levers for an NPP-headed government in a command /
   * dual-track country (`commandEconomyEnabled`). `secondEconomyTolerance`
   * feeds `commandEconomyTurn` (per-country override of the global GameConfig
   * lever); `planTightness` is the plan-side companion to fiscal stance.
   * Absent/null for market countries or before the governing brain runs.
   */
  commandStance?: PersistedCommandStance | null;

  /**
   * NPP Autonomy V5: the government's persistent goal records — what it
   * committed to, how each attempt was graded, and how many times in a row a
   * domain has now defeated it. Bounded to `GOAL_SLOT_CAP` (5) records, always;
   * there is no history array here and none may be added. Written only by the
   * Tier-1 governing-brain slot at v5 and above; absent everywhere else, which
   * is what makes a v4 world load and run unchanged.
   */
  governingGoals?: GoverningGoalState | null;

  /**
   * NPP Autonomy reshuffle-guard state: government-level last
   * reshuffle turn, per-portfolio consecutive-replacement history, and the
   * most recent replacement's reason/tenure/shortfall for observability.
   * Written only by `runMinisterialGovernance` on an actual replacement (or
   * escalation marking); read scoped by `governmentKey`, so a government
   * transition starts clean. Absent on older docs, which read as empty state.
   * Never consulted by caretaker or player-controlled paths.
   */
  ministerialReshuffle?: PersistedReshuffleGuardState | null;

  /** Set when a dissolution leaves the outgoing government in caretaker mode; ignored once a government is formed. */
  caretaker?: CaretakerState | null;
  /** Open succession for a vacant national executive office; cleared when it is filled. */
  succession?: ExecutiveSuccessionState | null;
}

export interface ExecutiveSuccessionState {
  office: string;
  fill: SuccessionFill;
  actingLabel: string;
  vacatedTurn: number;
  actingUntilTurn: number;
  fillByTurn: number;
  overdue: boolean;
}

export interface GovernmentConfidencePoint {
  turn: number | null;
  value: number;
  at: Date;
  reason: string;
}

// --- PMAppointmentVote ---

export type PMAppointmentVoteStatus = "active" | "passed" | "failed" | "cancelled";

export interface PMAppointmentVote {
  _id: ObjectId;
  countryId: CountryId;

  /** Which office this appointment vote fills. Absent = head of government (PM). */
  office?: "headOfState";

  // Nomination
  /** Player nominee. Null for NPP appointment or confidence votes. */
  nomineeCharacterId: ObjectId | null;
  /** NPP nominee, including autonomous post-election confidence votes. */
  nomineeNppId?: ObjectId | null;
  /** Discriminator. Absent on legacy docs, which are always character nominees. */
  nomineeMode?: "character" | "npp";
  nomineeName: string;
  nomineePartyId: string; // party sequentialId
  nominatedByCharacterId: ObjectId | null; // null for a system-filed NPP confidence motion
  nominationMode?: "member";
  formationType: GovernmentFormationType;

  // Coalition context — null for majority/minority
  coalitionId: number | null;
  coalitionPartyIds: string[] | null;
  /** Explicit parliamentary tolerance, distinct from cabinet support. */
  confidenceAbstentionPartyIds?: string[];

  // Votes
  votesFor: number;
  votesAgainst: number;
  votes: Record<string, "aye" | "nay">; // keyed by characterId or nppId string
  whippedFromVote?: WhippedFromVoteMap;

  // True when auto-filed as a post-election confidence motion.
  // Distinct failure semantics: a failed motion with no alternative
  // seated triggers unformGovernmentAndVacatePM.
  isConfidenceMotion?: boolean;

  // Lifecycle
  status: PMAppointmentVoteStatus;
  openedAt: Date;
  closesAt: Date; // openedAt + 24 hours
  /** Game turn on which voting closes. Server resolution uses this so the
   *  deadline doesn't drift with real-clock vs game-clock divergence.
   *  Optional during the transition; new votes set both. */
  closesOnTurn?: number;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// --- NoConfidenceVote ---

export type NoConfidenceVoteStatus = "active" | "passed" | "failed" | "cancelled";

export interface NoConfidenceVote {
  /** Serializes alternative PM filings with resolution of this vote. */
  pmAppointmentNominationRevision?: number;
  _id: ObjectId;
  countryId: CountryId;

  // Proposal
  /**
   * Character who proposed the vote. Null when the vote was auto-triggered
   * by the system (Phase 11b: parliamentary sovereign-default fallout).
   */
  proposedByCharacterId: ObjectId | null;
  proposedByName: string;
  targetPmCharacterId: ObjectId | null;
  targetPmNppId?: ObjectId | null;
  targetPmName: string;

  // Votes — all Commons MPs eligible
  votesFor: number; // votes to remove PM
  votesAgainst: number; // votes to keep PM
  votes: Record<string, "aye" | "nay">;
  whippedFromVote?: WhippedFromVoteMap;

  // Lifecycle
  status: NoConfidenceVoteStatus;
  openedAt: Date;
  closesAt: Date; // openedAt + 24 hours
  /** Game turn on which voting closes. Server resolution uses this so the
   *  deadline doesn't drift with real-clock vs game-clock divergence.
   *  Optional during the transition; new votes set both. */
  closesOnTurn?: number;
  closedAt: Date | null;
  turnProposed: number; // for 48-turn cooldown
  createdAt: Date;
  updatedAt: Date;
}
