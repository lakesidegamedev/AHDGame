import type { RegionalVote } from "@/lib/elections/rules/nationalVoteByRegion";
import type { SeatMargin } from "@/lib/elections/seatMargins";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import type { CountryId } from "@/lib/constants/countries";
import type {
  ContingentElectionDisplay,
  ContingentProjectionDisplay,
  PresidentialResolutionMode,
} from "@/lib/elections/presidentialResolutionDisplay";
import type { FactorLedgerSnapshot } from "@/lib/elections/engine/factorLedger";
import type { DemocraticHealthElectionSnapshot } from "@/lib/elections/engine/democraticHealth";

export interface Endorsement {
  nppId?: string;
  nppName?: string;
  characterId?: string;
  characterName?: string;
  type: "npp" | "player";
}

export interface CandidateDetail {
  id: string;
  characterId: string;
  characterName: string;
  avatarUrl?: string;
  borderKey?: string | null;
  tintColor?: string | null;
  party: string;
  partyName: string;
  partyColor: string;
  partyEcon: number;
  partySocial: number;
  isNPP: boolean;
  nppId: string | null;
  economicPosition: number;
  socialPosition: number;
  favorability: number;
  politicalInfluence: number;
  nationalInfluence: number;
  primaryScore: number;
  primaryScoreBreakdown?: import("@/lib/primaryScore").RegionalPrimaryScoreBreakdown;
  sharePct: number;
  primaryVotesCounted?: number;
  enteredAt: string;
  endorsements: Endorsement[];
  isYou: boolean;
  /** President: running mate profile/display ID (sequentialId when available) */
  runningMateId?: string | null;
  /** President: running mate character ObjectId for write actions like the picker modal */
  runningMateCharacterId?: string | null;
  /** President: running mate name */
  runningMateName?: string | null;
  /** President: character invited as running mate who has not accepted yet */
  pendingRunningMateCharacterId?: string | null;
  /** President: name of the invited running mate */
  pendingRunningMateName?: string | null;
  /** Campaign ID if a campaign exists for this candidate */
  campaignId?: string | null;
  /** Campaign cash on hand (funds) */
  campaignFunds?: number | null;
  /** Optional candidate-selected primary display color */
  campaignColor?: string | null;
  /** Presidential campaign strength (cumulative contributor boosts) */
  campaignStrength?: number | null;
  /** Presidential races: state the candidate is currently campaigning in */
  travelState?: string | null;
  /** Presidential general: nominee suspended active campaigning. */
  campaignSuspended?: boolean;
  endorsedCandidateName?: string | null;
  endorsementTargetWithdrawn?: boolean;
  /**
   * Phase B Support score (0..100). Server-side fog-of-war: populated
   * only for privileged viewers (admin OR viewer has a candidate in the
   * race). Undefined for opposing-party viewers and unauthenticated
   * sessions — the PersuasionDrivers card's supportDelta driver row
   * falls back to neutral (0pts) in that case.
   */
  support?: number;
  lastRallyTurn?: number;
  pendingSupportDrip?: number;
  constituencyId?: string;
  japanShugiinListOrder?: number;
  unionEndorsements?: Array<{
    unionId: string;
    unionName: string;
    effectDelta: number;
    isBackfire: boolean;
    status?: "active" | "withdrawn";
    betrayedBillTitle?: string;
  }>;
}

export interface PartyGroup {
  partyId: string;
  partyName: string;
  partyColor: string;
  countryId: CountryId;
  partyEcon: number;
  partySocial: number;
  hasCompetitivePrimary: boolean;
  candidates: CandidateDetail[];
  primaryShareBasis?: "counted" | "estimate";

  /**
   * Presidential primaries only: projected delegates per candidate id, awarded
   * states locked and the rest projected forward. `candidate.sharePct` is the
   * same figure expressed as a percentage of `totalDelegates`; these are the
   * raw counts the delegate race and the "to clinch" figures need.
   */
  projectedDelegates?: Record<string, number>;
  /**
   * Delegates actually awarded so far — the locked-in subset of
   * `projectedDelegates`, which is otherwise a forecast of the final total.
   */
  awardedDelegates?: Record<string, number>;
  /** Total delegates at stake in this party's primary. */
  totalDelegates?: number;
  /** Delegates needed to clinch the nomination (half the total, plus one). */
  delegateMajority?: number;
}

/** One wave of the presidential primary calendar, with its live status. */
export interface PrimaryCalendarWave {
  label: string;
  /** Turns remaining in the primary when this wave fires. */
  turnsRemaining: number;
  states: string[];
  /** "live": the wave has voted and its primary night is still counting. */
  status: "complete" | "live" | "upcoming";
}

export interface SnapshotEntry {
  candidateId: string;
  characterName: string;
  party: string;
  primaryScore: number;
  sharePct: number;
}

export interface SnapshotPoint {
  recordedAt: string;
  byParty: Record<string, SnapshotEntry[]>;
}

export interface VoteTurnSnapshot {
  turn: number;
  recordedAt: string;
  cumulativeVotes: Record<string, number>;
  sharesPct: Record<string, number>;
  /** Multi-seat general elections: projected seats at this turn (same method as `seatsEstimate`). */
  seatsEstimate?: Record<string, number>;
  participation?: import("@/lib/demographics/v2/rules").ParticipationSummary;
}

/** Per-state map data for presidential electoral map (stateId -> display data) */
export interface ElectoralMapState {
  color: string;
  label: string;
  tooltip: string[];
}

export interface GeneralVotes {
  usPresidentialWinnerId?: string;
  russianPresidentialResult?: ElectionVoteTally["russianPresidentialResult"];
  /** True when a first round sent the top two to a runoff, so it named no winner. */
  presidentialRunoffDecided?: boolean;
  totalVotes: Record<string, number>;
  candidateNames: Record<string, string>;
  candidateParties: Record<string, string>;
  /** candidateId → party hex colour, resolved server-side from the countryId-scoped party lookup. */
  candidateColors: Record<string, string>;
  finalized: boolean;
  /** Presidents elected by one national vote: that vote spread over the country's regions. */
  regionalVotes?: RegionalVote[];
  seatsEstimate: Record<string, number> | null;
  /** Live proportional races: votes to the next seat and cushion before losing one. */
  seatMargins?: Record<string, SeatMargin>;
  turnSnapshots: VoteTurnSnapshot[];
  /** President only: electoral votes per candidate */
  electoralVotesByCandidate?: Record<string, number>;
  /** President only: per-state map data for electoral map visualization */
  electoralMapData?: Record<string, ElectoralMapState>;
  /** President only: per-state vote/EV data for state detail modal */
  stateVoteData?: Record<
    string,
    { votesByCandidate: Record<string, number>; evByCandidate: Record<string, number> }
  >;
  /** President only: total electoral votes per state for the active preset (1990 vs 2020 census). */
  evByState?: Record<string, number>;
  /** President only: EV by turn for trend chart */
  evByTurn?: { turn: number; electoralVotesByCandidate: Record<string, number> }[];
  /** President only: per-state votes over time (stateId -> snapshots) */
  stateVotesOverTime?: Record<string, VoteTurnSnapshot[]>;
  /** President only: how the race was resolved when finalized */
  resolutionMode?: PresidentialResolutionMode;
  /** President only: House/Senate contingent breakdown when no EV majority */
  contingentResult?: ContingentElectionDisplay;
  /** President only, live race: projected contingent ballot when no EV majority is projected */
  contingentProjection?: ContingentProjectionDisplay;
  /** President only: contingent ballot failed and will retry next turn */
  contingentResolutionPending?: boolean;
  /** President only: tally finalized but executive seating incomplete */
  executiveSeatingPending?: boolean;
}

export type ElectionType =
  | "senate"
  | "house"
  | "stateSenate"
  | "governor"
  | "president"
  | "special_president"
  | "commons"
  | "primeMinister"
  | "regionalCouncil"
  | "shugiin"
  | "sangiin"
  | "bundestag"
  | "landtag"
  | "ministerPresident"
  | "chancellor"
  | "npcDelegate"
  | "peoplesCongress"
  | "dail"
  | "seanad"
  | "uachtaran"
  | "localCouncil"
  | "nationalAssembly";

export interface ElectionDetail {
  /** Sitting officeholder of a single-seat race, and whether they are on the ballot. */
  incumbent?: {
    name: string;
    party: string;
    running?: boolean;
    notRunningReason?: string | null;
  } | null;
  /** Seats decided district by district (see ElectionResponse). */
  seatsDecidedByDistrict?: boolean;
  id: string;
  seatId: string | null;
  electionType: ElectionType;
  usPresidentialMethod?: import("@/lib/countries/us/elections/presidentialAmendment").UsPresidentialElectionMethod;
  usPresidentialRunoffId?: string;
  usPresidentialFirstRoundId?: string;
  specialPresidentRound?: 1 | 2;
  specialPresidentRunoffId?: string;
  /** True only for Russia's native single-ballot presidential election. */
  russianPresidentialBallot?: boolean;
  /** The runoff opened from this first round, when the race went to two rounds. */
  presidentialRunoffElectionId?: string;
  /** Second round of a two-round presidential election, in any country. */
  isRunoff?: boolean;
  state: string;
  countryId: string;
  hungarianModernByElection?: { districtId: string };
  bulgarianFoundingRound?: {
    ruleVersion: "parallel-1990-v1";
    round: 1 | 2;
    newNominationDistrictIds?: string[];
  };
  hungarianModernAssembly?: { ruleVersion: "mixed-2011-v1" };
  japanShugiinRules?: {
    ruleVersion: "sntv-1991-v1" | "mixed-1994-v1";
    districtSeats: number;
    listSeats: number;
  };
  hungarianAssemblyRound?: {
    ruleVersion: "mixed-1989-v1";
    round: 1 | 2;
    vacancyDistrictIds?: string[];
  };
  senateClass: number | null;
  chamberClass: number | null;
  cycle: number;
  /** Baked LARP year (null on legacy/un-backfilled rows). */
  electionYear: number | null;
  prevElectionId?: string | null;
  nextElectionId?: string | null;
  status: string;
  totalSeats: number | null;
  startTime: string | null;
  endTime: string | null;
  primaryEndTime: string | null;
  // Turn-based deadlines — preferred for countdown timers (freeze on pause, no
  // wall-clock drift). Null on legacy rows; the timeline falls back to the
  // timestamp fields when these are absent.
  startTurn: number | null;
  endTurn: number | null;
  primaryEndTurn: number | null;
  durationHours: number | null;
  primaryDurationHours: number | null;
  inPrimary: boolean;
  isEnded: boolean;
  isUpcoming: boolean;
  inGeneral: boolean;
  /**
   * Candidates advancing per party from this race's primary, resolved
   * server-side against the live redistricting flag. Optional; consumers
   * fall back to 1.
   */
  primaryAdvanceCount?: number;
  /**
   * Presidential primaries only: the race's stagger calendar, each wave marked
   * complete or upcoming against the waves the engine has already run.
   */
  primaryCalendar?: PrimaryCalendarWave[];
  byParty: PartyGroup[];
  allCandidates: CandidateDetail[];
  snapshotHistory: SnapshotPoint[];
  generalVotes: GeneralVotes | null;
  myCharId: string | null;
  myCountryId?: string | null;
  myEndorsedCandidateId: string | null;
  /** The reader's party, set for presidential primaries only. */
  myPartyId?: string | null;
  /** The reader's own campaign in this race: candidate, manager or running mate. */
  myCampaignId?: string | null;
  isAdmin?: boolean;
  gameState: {
    isActive: boolean;
    pausedAt: string | null;
    lastTurnProcessed?: string | null;
    currentTurn?: number | null;
    regionMode?: "full" | "rp";
  } | null;

  /**
   * Phase B follow-up -- per-party prior-cycle seat-share for the race
   * (share of the seat pool the party held last cycle, 0..1). Sourced
   * from the most-recent resolved tally on the same seat key. Populated
   * for general-phase elections only, and never for a race with an
   * officeholder incumbency path (single-winner executives, US Senate) —
   * see `usesSeatShareIncumbency`, which keeps a vacant seat reading as an
   * open seat rather than inheriting the last holder's margin. Fed to the
   * PersuasionDrivers card's Incumbency driver row. Not fog-sensitive.
   */
  incumbentSeatShareByParty?: Record<string, number>;

  /**
   * Per-party registration percentage (0..100) for the race's state, from
   * `statePartyOrg.registration`. Fed to the PersuasionDrivers card so its
   * driver rows scale by the engine's effective peelable fraction.
   * State-scoped general-phase elections only. Not fog-sensitive.
   */
  persuasionRegByParty?: Record<string, number>;

  /**
   * Single-winner executive own-race only: sitting executive's party + approval
   * (0..100). Fed to the PersuasionDrivers card's Incumbency row so it shows the
   * approval-scaled shield/drag. Populated for general-phase Governor/President
   * own-races only.
   */
  incumbentPartyId?: string;
  incumbentApproval?: number;

  /**
   * Single-seat legislative own-race (US Senate): sitting senator's party +
   * consecutive terms for the card's flat incumbency shield. General-phase
   * Senate races where the incumbent is running.
   */
  legislativeIncumbentPartyId?: string;
  legislativeIncumbentTenureTerms?: number;

  /**
   * M5 — server-computed median voter for the policy-distance driver.
   * State-scoped races: the seat's own state turnout-weighted median.
   * US presidential: EV-weighted average of all states' medians.
   * Populated for general-phase elections only. Fed to the
   * PersuasionDrivers card's Policy alignment driver row.
   */
  medianVoter?: { ep: number; sp: number };

  /**
   * Per-party presidential coattail percentage tilt (presidentialModifier − 1,
   * ×100) for the Presidential Popularity row — the sitting President's party at
   * its national-approval-driven multiplier. General-phase non-presidential races.
   */
  presidentialCoattailPctByParty?: Record<string, number>;

  /**
   * Per-party gubernatorial coattail percentage tilt (govModifier − 1, ×100),
   * for the Gubernatorial Coattails row. Eligible US down-ballot generals.
   */
  gubernatorialCoattailPctByParty?: Record<string, number>;

  /** Per-party +5% nominal-share tilt for eligible UK regional midterms. */
  midtermOppositionBoostPctByParty?: Record<string, number>;

  /**
   * Per-state registration-lean breakdown for the presidential
   * RegistrationInfluenceCard (stateId → party shares + pool buckets).
   * Populated for the US presidential full view only. Fed to
   * `buildGeneralElectionViewModel`'s `regByState`.
   */
  regByState?: Record<
    string,
    {
      partyShares: { partyId: string; leanPct: number }[];
      independent?: number;
      unregistered?: number;
    }
  >;

  /**
   * Party display info (abbreviation + color) keyed by `partyId`
   * (sequentialId as a string), used to render `regByState`.
   */
  partyDisplayById?: Record<string, { abbr: string; color: string }>;

  /**
   * The seat's region electorate, for the turnout figure. `basis` says what the
   * count is: `eligible` is the voting-eligible population, `residents` is total
   * population, used only where a world has no cohort vectors. They differ by
   * roughly a quarter, so the display must label which it divided by. Absent for
   * nationwide races, which have no single regional electorate.
   */
  regionElectorate?: { count: number; basis: "eligible" | "residents" };
  /**
   * Display name of the region the race is held in, from the region doc.
   * Absent for nationwide races. Consumers used static US/UK/RU name maps
   * and fell back to the raw id ("BLR_HOM") everywhere else.
   */
  regionName?: string;

  /**
   * President only: the economic-referendum reading the engine recorded on the
   * vote tally, passed through by `_enrichElection`. Feeds the National Mood
   * gauge. Absent for races that ran before the channel existed.
   */
  economicReferendum?: {
    miseryIndex: number;
    sharePts: number;
    components: Array<{ key: string; label: string; contributionPts: number }>;
    fatigueMultiplier: number;
    /**
     * Share of the raw penalty forgiven by credit-for-response, in [0, 0.4].
     * Absent when no enacted bill qualified.
     */
    forgivenessFrac?: number;
    /** The bills that earned the forgiveness. */
    creditedBills?: Array<{ key: string; title: string; component: string; weight: number }>;
    incumbentPartyId?: string;
    incumbentPartyName?: string;
    incumbentPartyColor?: string;
    recordedTurn: number;
  };

  /** President only: institutional-health pressure passed through by `_enrichElection`. */
  democraticHealth?: DemocraticHealthElectionSnapshot & {
    rulingPartyName?: string;
    rulingPartyColor?: string;
  };

  /**
   * President only: the descriptive factor ledger passed through by
   * `_enrichElection`, fog-of-war applied. Feeds the Factor Ledger card.
   * Absent for races that ran before the ledger existed.
   */
  factorLedger?: FactorLedgerSnapshot;
}
