import type { ObjectId } from "mongodb";
import type { SenateClass } from "./officials";
import type { CountryId, ElectionMethod } from "@/lib/constants/countriesCoreTables";
import type { UsPresidentialElectionMethod } from "@/lib/countries/us/elections/presidentialAmendment";

/**
 * Known US election types. Still valid values for `Election.electionType`.
 * The field itself is widened to `string` on the interface to allow UK and
 * future country election types (e.g. "commons", "holyrood") without
 * expanding this union.
 */
export type ElectionType = "senate" | "house" | "stateSenate" | "governor" | "president";

/**
 * Known UK election types.
 * "commons" — Westminster general election constituency
 * "primeMinister" — PM selection (coalition/confidence vote)
 * "holyrood" — Scottish Parliament (future)
 * "senedd"   — Welsh Parliament (future)
 * "regionalCouncil" — UK regional council elections (five annual cohorts)
 */
export type UKElectionType =
  | "commons"
  | "snap_commons"
  | "special_commons"
  | "primeMinister"
  | "holyrood"
  | "senedd"
  | "regionalCouncil";

export type ElectionStatus = "upcoming" | "active" | "completed" | "resolved" | "cancelled";

export interface Election {
  /** National parties that declined seats when general-election resolution began. */
  legislativeAbstentionPartyIds?: string[];
  presidentialPolicyDebates?: Partial<
    Record<
      import("@/lib/debate/rules/presidentialPolicyDebates").PresidentialPolicyDebatePhase,
      {
        responses?: Record<
          string,
          import("@/lib/debate/rules/presidentialPolicyDebates").PresidentialDebateResponse
        >;
        results?: Record<string, number>;
        resolvedTurn?: number;
      }
    >
  >;
  /** Frozen when an American presidential race opens. Absent means Electoral College. */
  usPresidentialMethod?: UsPresidentialElectionMethod;
  usPresidentialRunoffId?: ObjectId;
  /** The runoff election opened from this first round (two-round presidential races outside the US). */
  specialPresidentRunoffId?: ObjectId;
  /** Player forecast-league entries keyed by character id. Absent until the first entry. */
  forecastLeague?: Record<
    string,
    {
      probabilities: Record<string, number>;
      submittedAtTurn: number;
      submittedAt: Date;
    }
  >;
  partyPositionRevision?: number;
  /** Serializes overlapping primary snapshot and ballot publications. */
  primarySnapshotRevision?: number;
  brazilPresidentialRound?: 1 | 2;
  brazilPresidentialMode?: "plurality" | "indirect" | "majority";
  brazilPresidentialPredecessorId?: ObjectId;
  /** Round of a two-round special presidential election; absent means round one. */
  specialPresidentRound?: 1 | 2;
  specialPresidentPredecessorId?: ObjectId;
  /** A modern Hungarian vacancy ballot freezes one existing district and electorate. */
  hungarianModernByElection?: {
    receiptId: string;
    parentReceiptId: string;
    districtId: string;
    registeredVoters: number;
  };
  /** Allocation rule fixed when the race opens, so reform only changes later races. */
  allocationMethod?: ElectionMethod;
  /** Frozen post-approval Japan lower-house method and regional tier capacities. */
  japanShugiinRules?: {
    ruleVersion: "sntv-1991-v1" | "mixed-1994-v1";
    districtSeats: number;
    listSeats: number;
    authorizedOnTurn?: number;
    reformBillId?: string;
  };
  /** Missing means legacy campaigning for this entire race. */
  campaignRulesVersion?: number;
  _id: ObjectId;
  countryId: CountryId;
  /**
   * The type of election. US values: ElectionType union.
   * UK values: UKElectionType union.
   * Widened to string to allow new countries without modifying these unions.
   */
  electionType: ElectionType | UKElectionType | string;
  state: string;
  senateClass?: SenateClass;
  /** Chamber class for multi-seat staggered elections (e.g. JP Sangiin Class 1/2). Separate from senateClass to avoid conflating single-seat US Senate with proportional JP upper chamber. */
  chamberClass?: 1 | 2;
  seatId?: string; // e.g. "US-senate-PA-1" — backfilled in migration
  cycle: number;
  /**
   * LARP calendar year of this election cycle, baked at spawn time from the
   * GameState preset's canonical anchors. Lets the UI label races consistently
   * (e.g. "1993 NPC Delegate" under 1991-default vs "2023 NPC Delegate" under
   * 2019-default) without re-deriving from cycle + preset at every read site.
   * Optional for legacy/un-backfilled rows — display sites fall back to
   * `electionToLarpYear(electionType, cycle, …, ctx)` when absent.
   */
  electionYear?: number;
  status: ElectionStatus;
  /** Temporary guard to prevent concurrent resolution processes from corrupting office data. */
  resolving?: boolean;
  /** When the current `resolving` claim was taken; a claim older than the lease cutoff can be retaken. */
  resolvingAt?: Date;
  candidacyRevision?: number;
  usDualNominationPending?: boolean;
  usDualGeneralDurationTurns?: number;
  totalSeats?: number;
  startTime?: Date;
  endTime?: Date;
  primaryEndTime?: Date;
  /** Game turns on which the election starts / primary closes / general closes.
   *  Server resolution prefers these so phase transitions don't drift with
   *  real-clock vs game-clock divergence. Optional during the transition;
   *  new elections set both. */
  startTurn?: number;
  endTurn?: number;
  primaryEndTurn?: number;
  /** National party manifestos have been finalized for this campaign. */
  manifestosFinalizedAt?: Date;
  usPrimaryNomination?: {
    boundary: string;
    winnerIds: string[];
    resolutionByParty: Record<
      string,
      import("@/lib/elections/resolution/conventionResolution").NominationResolutionResult
    >;
  };
  durationHours?: number;
  primaryDurationHours?: number;
  /**
   * Presidential ruleset the race is frozen to (stamped at spawn; see
   * elections/presidentialRuleset.ts). Absent on races that predate the seam,
   * which resolve to v1.
   */
  rulesetVersion?: number;
  /** A Russian direct ballot freezes its mandate, electorate and round. */
  russianPresidentialRound?: {
    round: 1 | 2;
    mandateSinceTurn: number;
    registeredVoters: number;
    predecessorElectionId?: ObjectId;
  };
  /** Bound first-Duma ballots share one mandate and frozen registration cohort. */
  russianDumaRound?: {
    /** Missing preserves the first decree for existing saves and repeat families. */
    electoralLaw?: "decree1993" | "law1995";
    cohortId: ObjectId;
    /** Absent on the original generation; repeats retain their original mandate identity. */
    rootCohortId?: ObjectId;
    generation?: number;
    predecessorElectionId?: ObjectId;
    mandateSinceTurn: number;
    tier: "constituency" | "list";
    registeredVoters: number;
    regionalDistrictCount?: number;
  };
  /** The first Council freezes one two-seat ballot per federal subject. */
  russianCouncilRound?: {
    cohortId: ObjectId;
    /** Repeats retain the original mandate and immutable predecessor ballot. */
    rootCohortId?: ObjectId;
    generation?: number;
    predecessorElectionId?: ObjectId;
    mandateSinceTurn: number;
    registeredVoters: number;
    districtNumber: number;
  };
  /** Native 1991 Hungarian campaigns freeze a whole-country count and round. */
  hungarianAssemblyRound?: import("../../countries/hu/rules/assemblyCampaign1991").Hu1991CampaignBinding;
  /** Founding Bulgarian two-ballot campaigns retain their whole-country receipt. */
  bulgarianFoundingRound?: import("../../countries/bg/rules/foundingCampaign1990").BgFoundingCampaignBinding;
  /** The authorized modern law freezes before general ballots exist. */
  hungarianModernAssembly?: {
    /** Frozen regional register; absent only on earlier native saves. */
    registeredVoters?: number;
    ruleVersion: "mixed-2011-v1";
    authorizedOnTurn?: number;
    reason: "parliamentary_decision" | "legacy_settlement";
  };
  /** Campaign Here boosts: districtIndex → partySeqId → active boost % (0..7.5). */
  districtCampaignBoosts?: Record<string, Record<string, number>>;
  /** Last completed decay, committed with the boost map. */
  districtCampaignBoostLastDecayTurn?: number;
  /**
   * True when this snap was IMPOSED by a peace settlement's regime change rather
   * than called from inside the country.
   *
   * Read by the perpetual spawner. A prime minister's snap drags the LARP calendar
   * forward, so the next regular race anchors to the snap's end turn; an imposed
   * one must not, because dissolving a chamber is the settlement's business and
   * rescheduling every future election is not. Absent on every other election.
   */
  imposedSnap?: boolean;
  /**
   * Legitimacy / opportunism assessment stamped when a parliamentary snap
   * election is triggered. Feeds the campaign modifier for the calling bloc
   * and surfaces the factor breakdown in election views.
   */
  snapLegitimacy?: import("@/lib/elections/rules/snapLegitimacy").ElectionSnapLegitimacy;
  /**
   * First election after a one-party-state conversion: the former ruling
   * party's reserved share of each region's seats and, on a forced
   * conversion, its vote penalty. Stamped by the post-conversion step on the
   * snap races it opens and applied at resolution
   * (`@/lib/elections/resolution/conversionTerms`). Absent on every other election.
   */
  conversionTerms?: {
    /** Former ruling party, as candidates store `party` (its sequentialId). */
    formerRulingPartyId: string;
    /** Reserved share of each region's seats, in percent. */
    legacyReservationPct: number;
    /** Forced conversions: the party's votes scale by `1 + penalty` (e.g. -0.2). */
    voteSharePenalty?: number;
  };
  /**
   * Scheduled LARP end turn inherited by the next regular lower-chamber race.
   * Set on UK Commons races and on races with a snap-shifted term clock.
   */
  shiftedScheduleEndTurn?: number;
  /**
   * Fraction of the region's electorate this race contests
   * (vacatedSeats / totalRegionSeats), stored so tally and UI can verify the
   * scaled pool. Present only on `special_commons` races.
   */
  byElectionCarve?: number;
  /** Vacancy docs claimed by this by-election (one race may fill several). */
  byElectionVacancyIds?: ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

export type CandidateStatus = "active" | "withdrawn";

export interface ElectionCandidate {
  partyPositionRevision?: number;
  /** Candidate-owned regional ad flights; effects expire by game turn. */
  targetedAds?: import("@/lib/campaignTargeting/rules").TargetedAd[];
  targetedAdsRevision?: number;
  _id: ObjectId;
  electionId: ObjectId;
  /** District selected at filing for Hungary or post-1994 Japan lower-house contests. */
  constituencyId?: string;
  /** Filed party-list order for the Japan post-1994 regional list tier. */
  japanShugiinListOrder?: number;
  /** Runtime uniqueness key for party constituency slots; independent nominees omit it. */
  japanShugiinDistrictPartyKey?: string;
  /** Denormalized from Election.countryId so party IDs are not ambiguous across countries. */
  countryId?: CountryId;
  characterId: ObjectId;
  characterName: string;
  party: string;
  status: CandidateStatus;
  seatsRequested?: number;
  /** Frozen first-Duma nomination order and bounded NPC list capacity. */
  russianDumaNomination?: {
    registrationOrder: number;
    nominationOrder: number;
    capacity: number;
  };
  /** One chosen 1991 Hungarian constituency; renewed rounds retain the root campaign actor. */
  hungarianAssemblyNomination?: { constituencyId?: string; rootCandidateId?: string };
  bulgarianFoundingNomination?: {
    constituencyId?: string;
    listDistrictId?: string;
    rootCandidateId?: string;
  };
  /** Frozen individual Council nomination order. */
  russianCouncilNomination?: { registrationOrder: number };
  /** Server-created nominee identity for an NPC profile representing a bounded slate. */
  boundedNpcNomineeId?: ObjectId;
  /** Shared-candidacy guard for a US Senate or presidential primary race. */
  candidacyException?: "us_senate" | "us_presidential_primary";
  presidentialNomineeAt?: Date;
  withdrawalReason?: "presidential_nomination";
  isNPP?: boolean;
  nppId?: ObjectId;
  enteredAt: Date;
  /**
   * Short-term candidate mood / momentum, 0..100, written by primary
   * resolution and campaign actions. NATIONAL scalar, not per state: applied
   * identically to every state's vote distribution by
   * `supportMoodMultiplier` (0.6x at 0, 1.0x at 50, 1.4x at 100). Undefined on
   * older rows, where it degrades to neutral 1.0x. Read by both the
   * general-election distribution and the primary stagger phase.
   */
  support?: number;
  withdrawnAt?: Date;
  /**
   * Set to "candidate" when the player pulled out through the withdraw route.
   * A voluntary withdrawal bars re-entry into the same election. System
   * withdrawals (inactivity, party switch, retirement) leave this unset.
   */
  withdrawnBy?: "candidate";
  /**
   * For president: running mate character ID. Cannot be current President.
   * Only set once the named character has accepted the invitation:
   * resolution reads this field, so nobody reaches the slate unasked.
   */
  runningMateId?: ObjectId;
  /** Character invited to be this nominee's running mate who has not answered yet. */
  pendingRunningMateId?: ObjectId;
  /** When the pending running-mate invitation was sent. */
  pendingRunningMateInvitedAt?: Date;
  /** Bound Russian tickets can pair a player or NPC nominee with an NPC vice-president. */
  russianRunningMateNppId?: ObjectId;
  /** Native Russian paired ballot is immutable once counting starts. */
  russianTicketLocked?: boolean;
  /** 2-char US state abbreviation (e.g. "CA", "TX") — for presidential travel system */
  travelState?: string | null;
  /** When the travel was last set */
  traveledAt?: Date;
  /**
   * President-general-only: state the ticket's running mate is campaigning in as a surrogate. Set on the nominee's candidate row (the running mate has no candidate row). Adds the ruleset's vpTravelPresenceWeight to the ticket's per-turn travel-presence favorability. Undefined until the running mate travels; degrades to no bonus on read.
   */
  runningMateTravelState?: string | null;
  /** When the running mate's surrogate travel state was last set. */
  runningMateTraveledAt?: Date | null;
  /**
   * President-primary-only: state the candidate is campaigning in during the primary phase.
   * Badge-only (does NOT relocate the character). Cleared when primary ends.
   */
  primaryCampaignState?: string | null;
  /** When primaryCampaignState was last set. */
  primaryCampaignedAt?: Date;
  /**
   * Ticking in-state primary bonus applied to the projection for `primaryCampaignState`.
   * Increments +1 per turn while camped, capped at PRIMARY_CAMPAIGN_TICK_CAP (5).
   * Resets to 0 on state change.
   */
  primaryCampaignTicks?: number;
  /**
   * True after this candidate has triggered the one-per-cycle home-state surge
   * action during this presidential primary. Cleared at primary resolution.
   */
  primarySurgeUsed?: boolean;
  /**
   * Percentage bonus applied to this candidate's votes ONLY in their home
   * state during primary projection + stagger. Set by the home-state surge
   * action (default 15 = +15%). Applies only while the primary is active;
   * cleared at primary resolution. Candidate-specific so the surge advantages
   * the surging candidate (unlike StatePartyOrg which affects everyone).
   */
  primarySurgeBoost?: number;

  /**
   * Queued Support drips from rally events: each entry pays `amountPerTurn`
   * Support points per turn for `turnsRemaining` turns. The accrual-tick
   * processor decrements each entry and prunes at zero. Undefined or empty
   * means no pending drips.
   */
  supportAccrual?: Array<{
    amountPerTurn: number;
    turnsRemaining: number;
  }>;

  /**
   * Turn number of the most recently fired one-shot rally action. Throttles the rally button (one one-shot per turn per candidate). Tour ticks do not update this field; they run automatically while the tour is active.
   */
  lastRallyTurn?: number;
  /** Consecutive rallies held in close succession (resets after resting 4+ turns). */
  rallyStreak?: number;

  /**
   * Phase B — when set, the rally tour is active for this candidate
   * and the per-turn campaign processor queues a fresh rally event
   * every turn. Stop the tour by unsetting (the trailing accrual still
   * fades naturally).
   */
  rallyTourActive?: boolean;

  /**
   * Presidential general-election only: nominee suspended active campaigning
   * and endorsed another ticket. The candidate stays on the ballot; 25% of
   * campaign strength transfers immediately, and 25% of per-state character
   * org boosts the endorsed nominee's electoral vote math each turn (no org
   * debited). Suspender retains existing votes but stops accumulating more.
   */
  campaignSuspended?: boolean;
  suspendedAt?: Date;
  /** ElectionCandidate._id of the endorsed nominee. */
  endorsedElectionCandidateId?: ObjectId;
  /** Set when the endorsed nominee withdraws; transfers stop but suspension remains. */
  endorsementTargetWithdrawnAt?: Date;
}
