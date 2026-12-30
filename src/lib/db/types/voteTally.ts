import type { ObjectId } from "mongodb";
import type { RankedBallot, PrStvResult } from "@/lib/elections/rules/prStv";
import type { DemocraticHealthElectionSnapshot } from "@/lib/elections/engine/democraticHealth";
import type { FactorLedgerSnapshot } from "@/lib/elections/engine/factorLedger";
import type { ParticipationSummary } from "@/lib/demographics/v2/rules";
import type { CanadianRidingResult } from "@/lib/countries/ca/rules/ridingResults";

export interface VoteTurnSnapshot {
  turn: number;
  /**
   * Half of a split turn: "early" is banked by the half-hour results tick
   * ahead of the turn, "rest" by the turn itself. Absent: the whole turn.
   */
  slicePart?: "early" | "rest";
  recordedAt: Date;
  cumulativeVotes: Record<string, number>;
  sharesPct: Record<string, number>;
  /** Multi-seat races only (house, stateSenate, commons, …): Hamilton seat projection at this turn. */
  seatsEstimate?: Record<string, number>;
  /** Demographics v2's electorate-wide turnout explanation for this turn. */
  participation?: ParticipationSummary;
  /** Native Council snapshots count valid voters separately from candidate marks. */
  russianCouncilBallot?: {
    registeredVoters: number;
    validBallots: number;
    againstAllVotes: number;
  };
}

/** Stored when primary resolves — canonical primary results for wiki/history. */
export interface PrimaryResultEntry {
  candidateId: string;
  characterName: string;
  party: string;
  primaryScore: number;
  sharePct: number;
  won: boolean;
}

export interface PrimaryResults {
  byParty: Record<string, PrimaryResultEntry[]>;
  recordedAt: Date;
}

/** Frozen holder identity and voting weight, including a completed AMS list tier. */
export interface ResolvedSeatHolder {
  identity: string;
  party: string;
  seats: number;
  seatSource: "direct" | "list";
}

export interface ElectionVoteTally {
  usPresidentialResult?: import("@/lib/elections/rules/twoRoundPresident").TwoRoundDecision;
  /** Immutable Canadian federal riding placement; provincial seat totals remain authoritative. */
  canadianRidingResult?: CanadianRidingResult;
  /** Frozen US House district winners/geometry; removed with this tally on reset. */
  houseDistrictResult?: import("@/lib/redistricting/rules/houseResult").HouseDistrictResult;
  /** Certified before any candidacy changes, so an interrupted count resumes with the same result. */
  directPresidentialResult?: import("@/lib/elections/rules/twoRoundPresident").TwoRoundDecision;
  brazilPresidentialResult?: import("@/lib/countries/br/rules/presidential").BrazilPresidentialDecision;
  _id: ObjectId;
  electionId: ObjectId;
  state: string;
  /** Explicit opt-in; absent tallies retain the country's existing allocator. */
  countingMethod?: "pr_stv";
  /** Original cast ballots, including preferences for subsequently unavailable candidates. */
  rankedBallots?: RankedBallot[];
  rankedPreferenceModel?: "same_party_then_policy_distance_v1";
  /** Frozen executed count; absent on historical and non-STV results. */
  prStvResult?: PrStvResult;
  totalVotes: Record<string, number>;
  /** HU post-2014: districtId -> candidateId -> constituency ballots. */
  huConstituencyVotes?: Record<string, Record<string, number>>;
  /** HU post-2014: partyId -> separate national-list ballots. */
  huListVotes?: Record<string, number>;
  /** HU post-2014: districtId -> partyId -> active nominee candidateId. */
  huDistrictSlate?: Record<string, Record<string, string>>;
  /** JP post-1994: statutory district ID -> candidate ID -> direct-vote marks. */
  japanShugiinConstituencyVotes?: Record<string, Record<string, number>>;
  /** JP post-1994: second-vote party marks by the election's regional list bloc. */
  japanShugiinListVotes?: Record<string, number>;
  candidateNames: Record<string, string>;
  candidateParties: Record<string, string>;
  /** Candidate kind at ballot time for bounded SNTV slate projections. */
  candidateIsNPP?: Record<string, boolean>;
  turnSnapshots: VoteTurnSnapshot[];
  finalized: boolean;
  /** Native first-Duma valid against-all ballots and certification outcome. */
  russianDumaBallot?: {
    invalidBallots?: number;
    issuedBallots?: number;
    againstAllVotes: number;
    invalidated?: boolean;
    outcome?: "elected" | "repeat";
    certifiedCohortId?: ObjectId;
  };
  /** Native Council candidate marks may total up to twice valid participation. */
  russianCouncilBallot?: {
    registeredVoters: number;
    validBallots: number;
    againstAllVotes: number;
    registrationOrderByCandidate: Record<string, number>;
    invalidated?: boolean;
    outcome?: "elected" | "repeat";
    certifiedCohortId?: ObjectId;
  };
  /** Counted Bulgarian list votes survive withdrawals; seats require a national count. */
  bgOrdinaryBallot?: true;
  /** Native Hungarian marks survive withdrawal while statutory counts remain pending. */
  hungarianAssemblyBallot?: true;
  /** Bulgarian founding marks survive withdrawal until native certification. */
  bulgarianFoundingBallot?: true;
  seatsEstimate?: Record<string, number>;
  /** Actual non-presidential resolver receipt. Absent on historical tallies. */
  resolutionPath?:
    | "pr_stv"
    | "single_winner"
    | "hare_quota"
    | "bg_ordinary_national"
    | "bg_founding_parallel"
    | "hu_statutory_mixed"
    | "districted_house"
    | "bloc_list"
    | "sainte_lague"
    | "ams_direct"
    | "ams";
  resolvedAtTurn?: number;
  resolvedSeatHolders?: ResolvedSeatHolder[];
  resolvedTotalSeats?: number;
  /** Stored when primary resolves; used for wiki election history. */
  primaryResults?: PrimaryResults;
  /**
   * Non-presidential primaries: cumulative PRIMARY ballots per candidate,
   * accrued by `recordPrimarySnapshots` over the primary's closing window (as
   * long as the race's general window; see primaryBallotWindow).
   * `resolvePrimariesIfNeeded` picks the nominee from these counts when they
   * exist (score fallback otherwise).
   *
   * Deliberately separate from `totalVotes`, which holds GENERAL ballots only:
   * seat estimates, swing-flow and general displays sum `totalVotes` and must
   * never see primary ballots in that denominator. Absent on legacy rows and
   * on races whose region lacks registration or demographic data. Presidential
   * primaries use `primaryStateVotes` / `primaryDelegates` instead.
   */
  primaryVotes?: Record<string, number>;
  /**
   * Last game turn an engine WITHOUT per-turn snapshots (NG president) accrued
   * into this tally. The accrual skips a turn it has already banked, so a
   * stalled turn that is cleared and re-run cannot count the slice twice.
   */
  lastAccruedTurn?: number;
  /**
   * Set when `lastAccruedTurn` holds only the early half of a split turn
   * (banked by the half-hour results tick); the turn's rest clears it.
   */
  lastAccruedSlice?: "early";
  createdAt: Date;
  updatedAt: Date;

  /** President only: votes per electoral unit (state or ME/NE district). unitId -> candidateId -> votes */
  totalVotesByUnit?: Record<string, Record<string, number>>;
  /** President only: electoral votes per candidate after resolution */
  electoralVotesByCandidate?: Record<string, number>;
  /** President only: how the race was resolved when finalized */
  resolutionMode?: "majority" | "contingent" | "contingent_deadlock";
  /** Russia counts popular ballots; no electoral votes are invented for display. */
  russianPresidentialResult?: {
    outcome: "won" | "runoff" | "repeat";
    winnerCandidateId?: string;
    round: 1 | 2;
    registeredVoters: number;
    participants: number;
  };
  /** President only: House/Senate contingent vote breakdown when no EV majority */
  contingentResult?: {
    eligiblePresidentCandidateIds: string[];
    eligibleVicePresidentCandidateIds: string[];
    houseDelegationVotes: Record<string, string | null>;
    houseVoteTotals: Record<string, number>;
    houseBallots?: Array<{
      ballot: number;
      activeCandidateIds: string[];
      delegationVotes: Record<string, string | null>;
      totals: Record<string, number>;
      reason: string;
      withdrawnCandidateId?: string;
    }>;
    senateVotes: Record<string, string | null>;
    senateVoteTotals: Record<string, number>;
    presidentWinnerId: string;
    vicePresidentWinnerId: string | null;
    houseThreshold: number;
    senateThreshold: number;
    deadlockBreakerUsed?: boolean;
    deadlockBreakerReason?: string;
    topElectoralVoteTotal: number;
    /** No House majority: an acting president serves while the House keeps voting. */
    houseDeadlocked?: boolean;
  };
  /**
   * President only: the House vote that stays open after a contingent deadlock.
   * The Senate's vice-presidential pick serves as acting president meanwhile.
   */
  contingentHouseVote?: {
    status: "open" | "closed";
    openedTurn: number;
    closesTurn: number;
    /** Contingent person id (character id, or `npp_<id>`). */
    actingPresidentId: string;
    actingPresidentName: string;
    eligibleCandidateIds: string[];
    /** House member id to the candidacy they back. */
    votes: Record<string, string>;
    /** Set when the House reaches a majority and the president is seated. */
    presidentWinnerId?: string;
    closedTurn?: number;
    /** Set at close when the House elected a president whose seating has not completed. */
    seatingPending?: boolean;
    /** Turn of the latest ballot; a ballot is claimed at most once per turn. */
    lastBallotTurn?: number;
    /** Latest turn on which House members who had not voted were reminded. */
    lastReminderTurn?: number;
    /** One ballot per turn after the opening one, oldest first. */
    ballots?: Array<{
      turn: number;
      delegationVotes: Record<string, string | null>;
      /** Delegations backing each active candidacy. */
      totals: Record<string, number>;
      /** Candidacy holding a delegation majority on this ballot, if any. */
      winnerId: string | null;
    }>;
    /**
     * Whips set by party chairs (`party:<sequentialId>`) and coalition chairs
     * (`coalition:<sequentialId>`). `candidateId` is a candidacy id or "free".
     */
    whips?: Record<
      string,
      { candidateId: string; setBy: string; setByName: string; setAt: Date; turn: number }
    >;
  };
  /** President only: per-unit turn snapshots for EV projection */
  unitTurnSnapshots?: Record<string, VoteTurnSnapshot[]>;
  /**
   * President only: the economic-referendum reading the engine applied on the
   * last accumulation turn (see `src/lib/elections/engine/economicReferendum.ts`).
   * Descriptive snapshot for the UI gauge — the shift is already baked into the
   * vote totals and must NOT be applied again anywhere downstream.
   */
  economicReferendum?: {
    miseryIndex: number;
    /** The shift actually applied, after any calibration scale. */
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
    recordedTurn: number;
  };
  /** President only: the institutional-health pressure applied on the last turn. */
  democraticHealth?: DemocraticHealthElectionSnapshot;
  /**
   * President only: the descriptive factor ledger the engine teed on the last
   * accumulation turn (see `src/lib/elections/engine/factorLedger.ts`). A
   * read-only decomposition of each candidate's votes into named factors
   * (state lean & standing, policy fit, name recognition, turnout, persuasion
   * swing, spoiler, national mood, campaign, and a rounding residual). Already
   * baked into the vote totals above — it is teed off them — so, exactly like
   * `economicReferendum`, it must NEVER be re-applied anywhere downstream.
   */
  factorLedger?: FactorLedgerSnapshot;
  /**
   * President only: frozen House/Senate chamber used for contingent ballots.
   * Captured when contingent resolution first runs so same-turn chamber flips
   * cannot change the ballot after down-ballot races resolve.
   */
  contingentChamberSnapshot?: {
    capturedAt: Date;
    houseDelegations: Array<{
      stateId: string;
      voters: Array<{
        id: string;
        party: string;
        economic: number;
        social: number;
        weight?: number;
      }>;
    }>;
    senators: Array<{
      id: string;
      party: string;
      economic: number;
      social: number;
      weight?: number;
    }>;
  };
  /** President only: set when contingent resolution failed and will retry next turn. */
  contingentResolutionPending?: boolean;
  /** President only: tally finalized but executive seating failed; retry seating only. */
  executiveSeatingPending?: boolean;
  /** President only: irrecoverable resolution failure recorded to prevent endless retries. */
  resolutionTerminalReason?: "winner_candidate_missing";
  /** President only: when an irrecoverable resolution failure became terminal. */
  resolutionTerminalAt?: Date;

  /**
   * President-primary-only: per-state intra-party votes accumulated during the final 6 turns.
   * Shape: partyId -> stateId -> candidateId -> votes
   */
  primaryStateVotes?: Record<string, Record<string, Record<string, number>>>;
  /**
   * President-primary-only: delegates awarded per candidate per party after stagger waves.
   * Shape: partyId -> candidateId -> delegates
   */
  primaryDelegates?: Record<string, Record<string, number>>;
  /**
   * President-primary-only: per-state delegates awarded, for historical display.
   * Shape: partyId -> stateId -> candidateId -> delegates
   */
  primaryDelegatesByState?: Record<string, Record<string, Record<string, number>>>;
  /**
   * President-primary-only: allocation method used for each state this cycle.
   * Snapshot frozen at primary start from state party chair choice.
   * Shape: partyId -> stateId -> "PR" | "WTA"
   */
  primaryAllocationByState?: Record<string, Record<string, "PR" | "WTA">>;
  /**
   * President-primary-only: stagger waves that have already run this cycle.
   * Each turn's wave stores `{ wave, turnsRemaining, statesVoted, recordedAt }`.
   */
  primaryWaveHistory?: {
    wave: number;
    turnsRemaining: number;
    statesVoted: string[];
    recordedAt: Date;
  }[];
  /**
   * President-primary-only: authoritative counter of stagger waves that have
   * run this cycle. Maintained atomically via `$inc` alongside the
   * `primaryWaveHistory` `$push`, so runtime control flow is robust against
   * accidental edits to the display history array. Trusted by
   * `runPrimaryStaggerWaveIfDue` when present; falls back to
   * `primaryWaveHistory.length` for legacy tallies without the counter.
   */
  primaryStaggerWavesRun?: number;
  /**
   * President-primary-only: accumulated, decayed expectation-beating momentum
   * points per candidate. A candidate that beats its projected national share in
   * a wave gains points (capped at `primaryMomentumCapPoints`); carried momentum
   * decays by `primaryMomentumDecay` each wave. Persisted only for races on the
   * stretched calendar; at cap 0 every value is 0 and the vote path is
   * unchanged. Distinct from the favorability-bump "momentum" (win/upset fav
   * bonuses applied to characters/npps) — this is the vote-share carry.
   * Shape: partyId -> candidateId -> accumulated decayed momentum points.
   */
  primaryMomentum?: Record<string, Record<string, number>>;
  /**
   * President-primary-only: per-wave momentum snapshot for history/replay. Each
   * entry records the post-decay momentum points for every party's candidates
   * after that wave resolved.
   */
  primaryMomentumByWave?: {
    wave: number;
    byParty: Record<string, Record<string, number>>;
    recordedAt: Date;
  }[];
  /**
   * President-primary-only: how each party's presidential nomination resolved.
   * Written once at primary close for races on a convention-enabled ruleset
   * (v3+). `delegate_majority` means a candidate held a pledged-delegate majority
   * on the first ballot; `convention` records the multi-ballot elimination that
   * released delegates by affinity until a survivor reached a majority of the
   * remaining delegates. Purely descriptive/audit — the nominee is also seated
   * through the normal primaryResults/elimination machinery. Absent on v1/v2
   * races (which keep the silent plurality pick). Shape: partyId -> resolution.
   */
  nominationResolution?: {
    byParty: Record<
      string,
      {
        mode: "delegate_majority" | "convention";
        winnerCandidateId: string;
        majorityThreshold: number;
        firstBallotLeaderId: string;
        ballots?: {
          ballot: number;
          tallies: Record<string, number>;
          eliminatedCandidateId?: string;
        }[];
        resolvedAt: Date;
      }
    >;
  };
  /**
   * President-primary-only: per-state polling trend during the pre-stagger
   * window. Each snapshot captures projected score per candidate per state for
   * each party, so the state-detail page can render a simple trend over time.
   * Capped at the 24 most-recent snapshots to bound document size.
   * Shape: snapshot -> partyId -> stateId -> candidateId -> projected score
   */
  primaryStatePollingHistory?: {
    turn: number;
    recordedAt: Date;
    byParty: Record<string, Record<string, Record<string, number>>>;
  }[];
}
