import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { ChairAlignment } from "@/lib/centralBank/chairAlignment";
import type { IterationStampFields } from "./gameState";

// ── Rate Change History ────────────────────────────────────────────────────────

/** Maximum rate hike (percentage points) per chair action. Also the threshold above which a cut becomes "aggressive". */
export const MAX_RATE_CHANGE_DELTA = 0.75;

/**
 * Policy rates move on a quarter-point grid. The rate API rejects anything off
 * it, so EVERY writer has to honour it: the autonomous NPP chair computes a
 * continuous Taylor-rule rate, and storing that raw permanently locks out the
 * next human chair. Stepping by 0.25 from an off-grid base is still off-grid.
 */
export const PRIME_RATE_STEP = 0.25;

/**
 * Snap a policy rate onto the quarter-point grid. 0.25 is exact in binary
 * floating point, so a snapped value stepped by 0.25 stays exact and the API's
 * multiple-of check holds without needing a tolerance.
 */
export function snapToPrimeRateGrid(rate: number): number {
  if (!Number.isFinite(rate)) return rate;
  return Math.round(rate / PRIME_RATE_STEP) * PRIME_RATE_STEP;
}

/** Dual-mandate Taylor-rule coefficients for the autonomous NPP chair. */
export const NPP_CHAIR_INFLATION_COEF = 1.0;
export const NPP_CHAIR_GROWTH_COEF = 0.5;
/** Fraction of the rate gap to close per eligible turn (dampening to avoid thrash). */
export const NPP_CHAIR_STEP_FRACTION = 0.5;
/** Target real GDP growth for the autonomous chair (matches TARGET_GROWTH in centralBankChairTurn.ts). */
export const NPP_CHAIR_TARGET_GROWTH = 2.0;
/** Activity rule for autonomous chairs: weight on the measured output gap (pts of rate per pt of gap). */
export const NPP_CHAIR_OUTPUT_GAP_COEF = 0.5;
/** Output gap read by the activity rule is clamped to +/- this many points. */
export const NPP_CHAIR_OUTPUT_GAP_CLAMP = 4;
/** Unemployment NAIRU read by the activity rule (same value as NAIRU in budget/inflation.ts). */
export const NPP_CHAIR_NAIRU = 5.0;
/** Activity rule: rate points per point of unemployment above NAIRU (subtracted). */
export const NPP_CHAIR_UNEMPLOYMENT_COEF = 0.5;
/** Unemployment gap read by the activity rule is clamped to [-2, 4] points around NAIRU. */
export const NPP_CHAIR_UNEMPLOYMENT_GAP_MIN = -2;
export const NPP_CHAIR_UNEMPLOYMENT_GAP_MAX = 4;
/** Lowest rate an autonomous chair targets under the activity rule. */
export const NPP_CHAIR_RATE_FLOOR = 0.25;

/**
 * Inflation overshoot (pp above target) tiers that widen the per-move hike cap
 * so central banks can always outrun escalating inflation instead of losing the
 * race to V2 CPI steps.
 */
const NPP_CHAIR_HIGH_INFLATION_GAP = 5;
const NPP_CHAIR_CRISIS_INFLATION_GAP = 12;
const NPP_CHAIR_HYPER_INFLATION_GAP = 22;
/** Per-move hike cap (pp) at the elevated inflation tier (5+ pp over target). */
export const NPP_CHAIR_HIGH_INFLATION_HIKE_DELTA = 3;
/** Per-move hike cap (pp) at the crisis inflation tier (12+ pp over target). */
export const NPP_CHAIR_CRISIS_HIKE_DELTA = 6;
/** Per-move hike cap (pp) at the runaway/hyperinflation tier (22+ pp over target). */
export const NPP_CHAIR_HYPER_HIKE_DELTA = 12;
/** Highest policy rate any rate writer may reach, leaving headroom above runaway expected CPI. */
export const PRIME_RATE_CEILING = 100;

/**
 * Per-move hike cap (pp) given inflation minus target. Autonomous chairs, human
 * chairs, government rate setters and the committee all read this one rule, so
 * the widened cap cannot drift between the server checks and the rate UI.
 */
export function maxHikeDeltaFor(inflationGap: number | null | undefined): number {
  if (typeof inflationGap !== "number" || !Number.isFinite(inflationGap)) {
    return MAX_RATE_CHANGE_DELTA;
  }
  if (inflationGap >= NPP_CHAIR_HYPER_INFLATION_GAP) return NPP_CHAIR_HYPER_HIKE_DELTA;
  if (inflationGap >= NPP_CHAIR_CRISIS_INFLATION_GAP) return NPP_CHAIR_CRISIS_HIKE_DELTA;
  if (inflationGap >= NPP_CHAIR_HIGH_INFLATION_GAP) return NPP_CHAIR_HIGH_INFLATION_HIKE_DELTA;
  return MAX_RATE_CHANGE_DELTA;
}

/** Maximum rate cut (percentage points) per chair action under ordinary conditions — chairs may cut more aggressively at the cost of scrutiny. */
export const MAX_RATE_CUT_DELTA = 1.75;

/**
 * Deflation undershoot (pp below target) tiers that widen the per-move cut cap
 * so central banks can arrest deflationary spirals instead of crawling down at
 * 1.75 pp per move.
 */
const NPP_CHAIR_DEFLATION_GAP = -4;
const NPP_CHAIR_DEEP_DEFLATION_GAP = -6;
/**
 * Restrictive policy-rate excess (primeRate - neutralRate, in pp) tiers that
 * let central banks unwind crisis tightening once inflation drops to/below
 * target or enters deflation.
 */
const RESTRICTIVE_UNWIND_ELEVATED_EXCESS = 10;
const RESTRICTIVE_UNWIND_CRISIS_EXCESS = 20;
const DEFLATION_RESTRICTIVE_ELEVATED_EXCESS = 8;
const DEFLATION_RESTRICTIVE_CRISIS_EXCESS = 16;

/** Per-move cut cap (pp) at the deflation / elevated restrictive-unwind tier. */
const NPP_CHAIR_DEFLATION_CUT_DELTA = 3;
/** Per-move cut cap (pp) at the deep deflation / crisis restrictive-unwind tier. */
export const NPP_CHAIR_DEEP_DEFLATION_CUT_DELTA = 6;
/** Per-move cut cap (pp) when unwinding ultra-restrictive crisis rates during deflation. */
const NPP_CHAIR_CRISIS_CUT_DELTA = 12;

interface MaxCutDeltaOptions {
  /** Actual realized CPI minus target (pp), so stale positive expectations cannot mask deep deflation. */
  actualInflationGap?: number | null;
  /** Current policy prime rate (%). */
  primeRate?: number | null;
  /** Neutral prime rate (%) for the bank's home/anchor country. */
  neutralRate?: number | null;
}

/**
 * Most deflationary inflation gap between the blended effective gap and the
 * actual realized CPI gap. Prevents lagging positive inflation expectations
 * from masking active deflation when determining emergency cut caps or
 * deflation cooldowns.
 */
function effectiveDeflationGap(
  inflationGap: number | null | undefined,
  actualInflationGap?: number | null
): number | null {
  const eff =
    typeof inflationGap === "number" && Number.isFinite(inflationGap) ? inflationGap : null;
  const act =
    typeof actualInflationGap === "number" && Number.isFinite(actualInflationGap)
      ? actualInflationGap
      : null;
  if (eff !== null && act !== null) return Math.min(eff, act);
  return act ?? eff;
}

/**
 * Per-move cut cap (pp, positive number) given inflation minus target plus
 * optional realized CPI gap and policy restrictiveness. Autonomous chairs,
 * human chairs, government rate setters, the committee, and the rate UI all
 * read this one rule so server checks and UI never drift.
 */
export function maxCutDeltaFor(
  inflationGap: number | null | undefined,
  options?: MaxCutDeltaOptions
): number {
  const cutGap = effectiveDeflationGap(inflationGap, options?.actualInflationGap);
  if (cutGap === null) return MAX_RATE_CUT_DELTA;

  const prime = options?.primeRate;
  const neutral = options?.neutralRate;
  const restrictiveExcess =
    typeof prime === "number" &&
    Number.isFinite(prime) &&
    typeof neutral === "number" &&
    Number.isFinite(neutral)
      ? prime - neutral
      : null;

  if (cutGap <= NPP_CHAIR_DEFLATION_GAP) {
    if (restrictiveExcess !== null && restrictiveExcess >= DEFLATION_RESTRICTIVE_CRISIS_EXCESS) {
      return NPP_CHAIR_CRISIS_CUT_DELTA;
    }
    if (
      cutGap <= NPP_CHAIR_DEEP_DEFLATION_GAP ||
      (restrictiveExcess !== null && restrictiveExcess >= DEFLATION_RESTRICTIVE_ELEVATED_EXCESS)
    ) {
      return NPP_CHAIR_DEEP_DEFLATION_CUT_DELTA;
    }
    return NPP_CHAIR_DEFLATION_CUT_DELTA;
  }

  // Once CPI has cooled to or below target, let banks unwind crisis-era rates
  // without overshooting below neutral (prime - 3 >= neutral + 7, prime - 6 >= neutral + 14).
  if (cutGap <= 0 && restrictiveExcess !== null) {
    if (restrictiveExcess >= RESTRICTIVE_UNWIND_CRISIS_EXCESS) {
      return NPP_CHAIR_DEEP_DEFLATION_CUT_DELTA;
    }
    if (restrictiveExcess >= RESTRICTIVE_UNWIND_ELEVATED_EXCESS) {
      return NPP_CHAIR_DEFLATION_CUT_DELTA;
    }
  }

  return MAX_RATE_CUT_DELTA;
}

/** Scrutiny (chairInfamy) penalty applied immediately when a chair cuts by more than MAX_RATE_CHANGE_DELTA under ordinary conditions. */
export const AGGRESSIVE_CUT_SCRUTINY = 10;

/** Number of turns a chair must wait between rate changes under ordinary conditions. */
export const RATE_CHANGE_COOLDOWN_TURNS = 6;
/** Emergency cooldown (turns) during high inflation (10+ pp over target) or deflation (-4+ pp). */
export const EMERGENCY_RATE_CHANGE_COOLDOWN_TURNS = 3;
/** Severe crisis cooldown (turns) once inflation exceeds target by 20+ pp or deflation reaches -6+ pp. */
export const SEVERE_RATE_CHANGE_COOLDOWN_TURNS = 2;

/**
 * Effective rate-change cooldown (turns) given inflation minus target (and
 * optional actual realized CPI gap). Shortens during severe inflation or
 * deflation so policy can stay ahead of unanchored expectations without
 * changing normal-regime cadence.
 */
export function rateChangeCooldownFor(
  inflationGap: number | null | undefined,
  actualInflationGap?: number | null
): number {
  const eff =
    typeof inflationGap === "number" && Number.isFinite(inflationGap) ? inflationGap : null;
  const deflationGap = effectiveDeflationGap(inflationGap, actualInflationGap);
  if ((eff !== null && eff >= 20) || (deflationGap !== null && deflationGap <= -6)) {
    return SEVERE_RATE_CHANGE_COOLDOWN_TURNS;
  }
  if ((eff !== null && eff >= 10) || (deflationGap !== null && deflationGap <= -4)) {
    return EMERGENCY_RATE_CHANGE_COOLDOWN_TURNS;
  }
  return RATE_CHANGE_COOLDOWN_TURNS;
}

/**
 * Effective FOMC meeting cadence (turns) given inflation minus target (and
 * optional actual realized CPI gap). Convenes emergency sessions twice as
 * often during inflation/deflation crises.
 */
export function fomcMeetingIntervalFor(
  inflationGap: number | null | undefined,
  actualInflationGap?: number | null
): number {
  const eff =
    typeof inflationGap === "number" && Number.isFinite(inflationGap) ? inflationGap : null;
  const deflationGap = effectiveDeflationGap(inflationGap, actualInflationGap);
  if ((eff !== null && eff >= 10) || (deflationGap !== null && deflationGap <= -4)) {
    return Math.max(2, Math.floor(FOMC_MEETING_INTERVAL_TURNS / 2));
  }
  return FOMC_MEETING_INTERVAL_TURNS;
}

/**
 * Turns a government that holds the policy rate may leave it untouched before
 * the Treasury acts on the bank's standing advice (one quarter at 48 turns per
 * year). The government can still set the rate at any time.
 */
export const GOVERNMENT_RATE_IDLE_TURNS = 12;

/**
 * Rate-change records kept on a bank. Every writer must slice to this same
 * number: the FOMC path capped at 96 while the direct-set path capped at 50, so
 * whichever moved the rate last silently truncated the other's records. One
 * constant, so the published history means the same thing on every bank.
 */
export const RATE_HISTORY_MAX = 96;

/**
 * EMA window (turns) for `primeRateSmoothed`. ~6 turns puts the half-life
 * around 4 turns: a 3pp policy swing reaches the market over several hours of
 * real time instead of in one repricing pass.
 */
export const COC_SMOOTHING_TURNS = 6;

export interface RateChangeRecord {
  previousRate: number;
  newRate: number;
  changedBy: ObjectId;
  changedByName: string;
  changedAt: Date;
  reason?: string;
}

// ── FOMC Committee ─────────────────────────────────────────────────────────────
//
// The single-chair bank is generalised into a rate-setting committee (FOMC). The
// chair proposes a motion (hike / cut / hold) each meeting; the seated governors
// vote. NPP (technocrat) seats vote automatically off the same Taylor rule the
// autonomous chair uses, tilted by their hawk/dove alignment. Player seats are
// notified and given a real-time window to vote; a no-show counts as an abstain.
// A motion passes on a strict majority of seated governors. Vacancies do not
// count, while a seated governor without a ballot abstains.

/** Voting seats on the committee (chair included). Odd so majorities are clean. */
export const FOMC_BOARD_SIZE = 7;

/**
 * Countries whose central bank uses the FOMC committee model. Other central
 * banks use the single-governor / government-controlled model; seeding a
 * committee elsewhere blocks their government and legislative rate-setting
 * paths.
 */
export const FOMC_COMMITTEE_COUNTRY_IDS: ReadonlySet<string> = new Set(["US"]);

/** Hard cap on executed rate changes (hikes + cuts, holds are free) per 4-year term. */
export const RATE_CHANGES_PER_TERM = 16;

/** Turns in a full board/chair term (4 game years × 48 turns/year). Mirrors CHAIR_TERM_TURNS. */
export const FOMC_TERM_TURNS = 192;

/** Turns between scheduled FOMC meetings (48 turns/year ⇒ 6 meetings/game-year). */
export const FOMC_MEETING_INTERVAL_TURNS = 8;

/** Real-time window (ms) a seated player has to cast a ballot before the meeting resolves. */
export const FOMC_PLAYER_VOTE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Game-clock window (turns) matching the 24h wall clock (~1 turn/hour), for meetings and confirmations. */
export const FOMC_VOTE_WINDOW_TURNS = 24;

/**
 * Turns between repeats of the "board seats are vacant" notice to the
 * executive. Vacant seats can only be filled by presidential nomination, so an
 * unstaffed board silently deadlocks every rate motion; the
 * reminder keeps the one player who can act aware without nagging every turn.
 */
export const FOMC_VACANCY_REMINDER_INTERVAL_TURNS = 48;

/** A motion / ballot direction. */
export type FomcVote = "hike" | "cut" | "hold";

/** Who occupies a seat. "vacant" seats abstain and count against the board majority. */
type FomcOccupantType = "player" | "npp" | "vacant";

/** One governor seat on the committee. */
export interface FomcSeat {
  /** Stable slot id (e.g. "seat-1"). Seat 1 is conventionally the chair. */
  seatId: string;
  isChair: boolean;
  occupantType: FomcOccupantType;
  /** Player / NPP-politician character occupant, if any. */
  characterId: ObjectId | null;
  characterName: string | null;
  /** Technocrat NPP occupant (autonomous voter) when no character is seated. */
  nppId: ObjectId | null;
  /** Monetary temperament driving this seat's auto-vote. */
  alignment: ChairAlignment;
  appointedByPresidentId: ObjectId | null;
  appointedAtTurn: number | null;
  /** Staggered expiry so at most one seat opens per window. */
  termExpiresAtTurn: number | null;
}

/** One cast ballot in the active meeting. */
export interface FomcBallot {
  seatId: string;
  vote: FomcVote;
  /** True when auto-cast by an NPP seat or by no-show fallback; false for a live player vote. */
  auto: boolean;
  castAt: Date;
}

type FomcMeetingStatus = "voting" | "resolved";

/** A single rate-setting meeting. At most one is active per bank at a time. */
export interface FomcMeeting {
  meetingId: string;
  openedAtTurn: number;
  openedAt: Date;
  /** Chair's proposed motion for this meeting. */
  motion: FomcVote;
  /** Signed pp applied to primeRate if the motion passes (0 for a hold). */
  proposedDelta: number;
  status: FomcMeetingStatus;
  ballots: FomcBallot[];
  /** Wall-clock deadline for player seats. Turn boundary is the hard deadline. */
  playerVoteDeadline: Date;
  /** Game-clock turn on which the meeting force-resolves regardless of pending ballots. */
  resolvesOnTurn: number;
  result?: "passed" | "failed";
  /** Vote outcome remains separate from whether current policy permits execution. */
  executionOutcome?: "applied" | "blocked" | "not-required";
  executionBlockedReason?: string;
  resolvedAt?: Date;
  resolvedAtTurn?: number;
}

export type FomcNominationStatus =
  import("./cabinet").CabinetNominationStatus | "confirmed_pending_term";

/**
 * A President's nomination of a nominee (player, NPP politician, or technocrat)
 * to a specific committee seat. Senate-confirmed via the same lifecycle as
 * cabinet nominations. On confirmation the nominee is installed into the target
 * seat on `fomcBoard`; on rejection the seat is untouched.
 */
export interface FomcNomination extends IterationStampFields {
  _id: ObjectId;
  countryId: CountryId;
  /** centralBanks._id the seat belongs to. */
  bankId: string;
  /** Target seat on fomcBoard. */
  seatId: string;
  /** Nominate into the chair role (also flips the seat's isChair on confirmation). */
  makeChair?: boolean;
  /** Incumbent pinned when a US chair nomination is submitted. */
  chairAppointment?: { seatId: string; occupantId: string | null; appointedAtTurn: number | null };
  /** Player / NPP-politician nominee (has a character/NPP politician id). */
  nomineeCharacterId: ObjectId | null;
  /** Technocrat NPP nominee. */
  nomineeNppId: ObjectId | null;
  nomineeName: string;
  nomineeParty?: string;
  /** Whether the seat becomes a live player seat or an autonomous NPP seat. */
  occupantType: "player" | "npp";
  /** Hawk/dove temperament the President assigns to the seat. */
  alignment: ChairAlignment;
  proposedByPresidentId: ObjectId;
  proposedByPresidentName: string;
  status: FomcNominationStatus;
  /** Turn when a pre-expiry confirmed nominee takes office (set while status is confirmed_pending_term). */
  effectiveTurn?: number;
  votesFor: number;
  votesAgainst: number;
  votesAbstain: number;
  votes: Record<string, "for" | "against" | "abstain">;
  whippedFromVote?: Record<string, string>;
  votingStartedAt?: Date;
  votingEndsOnTurn?: number;
  proposedAt: Date;
  confirmedAt?: Date;
  rejectedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

// ── Central Bank Document ──────────────────────────────────────────────────────

/** Per-turn snapshot for charting a single value over time */
export interface TurnSnapshot {
  turn: number;
  rate: number;
}

/** Executive nomination for central bank chair */
export interface CentralBankNomination {
  characterId: ObjectId;
  characterName: string;
  nominatedBy: ObjectId;
  nominatedByName: string;
  nominatedAt: Date;
}

/** Chair selection awaiting the nominee's acceptance (player characters only) */
export interface ChairSelectionPending {
  characterId: ObjectId;
  characterName: string;
  pool: "political" | "economic";
  proposedAt: Date;
  proposedAtTurn: number;
  /** Present when the pending pick came from the executive nomination pool */
  appointedByExecutiveId: ObjectId | null;
  /** Nominees who declined this cycle (used to skip them on re-selection) */
  declinedCharacterIds: ObjectId[];
  /** Confirmed Senate nomination authorizing a US chair offer. */
  fomcNominationId?: ObjectId;
}

/** Individual lobbying contribution (aggregated for public display) */
export interface CentralBankLobbyEntry {
  targetCharacterId: ObjectId;
  targetCharacterName: string;
  lobbyistCharacterId: ObjectId;
  amount: number;
  createdAt: Date;
}

/** One Treasury → FX reserve transfer entry (ring buffer, last N turns). */
export interface TreasuryTransferRecord {
  turn: number;
  transferredBy: ObjectId;
  transferredByName: string;
  /** Home-currency face value transferred from federal surplus to CB reserveBalance. */
  amount: number;
  justification?: string;
  createdAt: Date;
}

export interface CentralBank {
  /** Standalone-safe paid FX publication, cleared after the quote is published. */
  fxInterventionSettlement?: import("@/lib/currency/intervention/settlement").FxSettlement;
  lastFxInterventionTurn?: number;
  /** Version and recoverable owner shared by LOC publication and reserve transfers. */
  locBookRevision?: number;
  locReserveCreditRevision?: number;
  pendingLocReserveCredit?: {
    key: string;
    token: string;
    generation: number;
    status: "claimed" | "delivered" | "rejected";
    error?: string;
  };
  pendingLocBookMutationId?: string;
  /** Common policy authority; this document retains its national financial accounts. */
  monetaryAuthorityId?: string;
  /** Country ID (e.g. "US", "UK") — used as _id */
  _id: string;
  countryId: CountryId;
  chairCharacterId: ObjectId | null;
  chairCharacterName: string | null;
  chairAppointedAt: Date | null;
  chairAppointedBy: ObjectId | null;
  /** "character" (player/NPP-politician chair, default) or "npp" (autonomous technocrat chair). */
  chairMode?: "character" | "npp";
  /** ObjectId of the technocrat NPP acting as chair when chairMode === "npp". */
  chairNppId?: import("mongodb").ObjectId | null;
  /**
   * Monetary-policy temperament of the seated chair. Biases the autonomous
   * (chairMode === "npp") Taylor-rule rate setting: a hawk fights inflation
   * harder and is quicker to hike / slower to cut; a dove tolerates inflation
   * for growth and is quicker to cut / slower to hike. Absent ⇒ no bias.
   */
  chairAlignment?: "hawk" | "dove";
  primeRate: number;
  /**
   * EMA of primeRate (alpha 1/COC_SMOOTHING_TURNS, advanced once per turn by
   * fomcMeetingTurn). The share-price formula discounts earnings by this
   * rather than the spot rate: with hourly turns and an active FOMC the spot
   * rate can move +-0.75pp every few turns, and full instant transmission
   * whipsawed every listed corp's valuation with it. The exchange prices the
   * policy TREND; every other prime-rate consumer (loans, coupons, growth
   * cost) stays on spot, because those really do reprice immediately.
   */
  primeRateSmoothed?: number;
  rateHistory: RateChangeRecord[];
  /**
   * Fraction (0..1) of private-bank deposits that must be held unlent.
   * The central bank's third monetary lever alongside the prime rate and
   * Regulation Q corridors. Absent => era default (see banking/reserves.ts).
   */
  bankReserveRequirement?: number;
  /** Overnight Reverse Repo (ON RRP) offering rate (% annualized). Null/absent = facility inactive. */
  overnightRepoRate?: number | null;
  /** Optional explicit ON RRP M2 sterilization target set by the chair (native currency). */
  overnightRepoTargetDrain?: number;
  /** Current liquidity sterilized inside the ON RRP facility (removed from externalBroadMoney / M2). */
  overnightRepoBalance?: number;
  /** Lifetime interest paid to ON RRP counterparties. */
  overnightRepoInterestPaidLifetime?: number;
  /** Turn idempotency stamp for ON RRP settlement. */
  lastOvernightRepoTurn?: number;
  /** Turn idempotency stamp for macro reserve-requirement broad-money pass. */
  lastReserveMacroTurn?: number;
  /** Interest on Reserve Balances (% annualized) paid to commercial banks on vault cash reserves. */
  iorbRate?: number | null;
  /** Lifetime IORB interest paid into commercial bank reserve vaults. */
  iorbInterestPaidLifetime?: number;
  /** Chair-tunable discount window penalty spread over prime (pp). Absent => default 3 pp. */
  discountWindowSpreadPp?: number | null;
  /** Chair-tunable Regulation Q deposit offset corridor override (pp vs prime). */
  regQDepositCorridor?: { minOffset: number; maxOffset: number } | null;
  /** Chair-tunable Regulation Q lending offset corridor override (pp vs prime). */
  regQLendingCorridor?: { minOffset: number; maxOffset: number } | null;
  /** Chair-set inflation target override (%). Absent => era baseline target. */
  targetInflationOverride?: number | null;
  /** Turn the inflation target was last revised (enforces cooldown). */
  lastTargetChangeTurn?: number;
  /** Formal committee/chair forward guidance stance affecting inflation expectations. */
  forwardGuidance?: "hawkish" | "neutral" | "dovish";
  /** Short guidance statement published alongside forwardGuidance. */
  forwardGuidanceNote?: string;
  /** Turn forward guidance was last published. */
  forwardGuidanceTurn?: number;
  /** Turn number of the chair's most recent rate change. Used to enforce a cooldown between adjustments. */
  lastRateChangeTurn?: number;
  /**
   * Turn of the most recent standing-advice move on a government-controlled
   * bank (see `processNppChairAutoRate`). Kept apart from `lastRateChangeTurn`
   * so the fallback never starts or extends the government's own cooldown.
   */
  lastStandingAdviceTurn?: number;
  /** Chair infamy (0-100). Ticks up with high inflation / low growth, down with the inverse. */
  chairInfamy: number;
  /**
   * Consecutive turns the bank has held the stance the rate corridor calls for.
   * Maturing the streak pays down scrutiny regardless of whether inflation has
   * responded yet — credibility bought with resolve rather than results.
   */
  resolveStreak?: number;
  /** Turn number when the current chair's term expires */
  chairTermExpiresAtTurn: number | null;
  /**
   * FOMC committee seats (chair + governors). Absent on legacy single-chair banks;
   * seeded at iteration start. When present, rate moves are decided by committee vote.
   */
  fomcBoard?: FomcSeat[];
  /** The meeting currently taking votes, if any. */
  activeFomcMeeting?: FomcMeeting | null;
  /** Executed rate changes (hikes + cuts) so far this term. Capped at RATE_CHANGES_PER_TERM. */
  rateChangesThisTerm?: number;
  /** Turn the current committee term began — resets rateChangesThisTerm. */
  fomcTermStartedAtTurn?: number;
  /** Turn of the most recently opened FOMC meeting (paces the meeting cadence). */
  lastFomcMeetingTurn?: number;
  /**
   * Turn the executives were last notified that committee seats sit vacant
   * (throttles the vacancy reminder to one notice per
   * FOMC_VACANCY_REMINDER_INTERVAL_TURNS). Stamped by processFomcMeetings.
   */
  lastFomcVacancyNoticeAtTurn?: number | null;
  /** Recent resolved meetings (ring buffer) for dissent history / charting. */
  fomcMeetingHistory?: FomcMeeting[];
  /** When set, the next chair must accept before the appointment is finalized */
  chairSelectionPending?: ChairSelectionPending | null;
  /** Serializes one US chair nomination or confirmed offer at a time. */
  chairNominationId?: ObjectId | null;
  /** Executive nominations for the next chair selection */
  nominations: CentralBankNomination[];
  /** Lobbying contributions — individual entries, aggregated for display */
  lobbyingPool: CentralBankLobbyEntry[];
  /** Per-turn snapshots of the interest rate (capped at 48 = 1 game year) */
  interestRateHistory: TurnSnapshot[];
  /** Per-turn snapshots of the inflation rate (capped at 48 = 1 game year) */
  inflationHistory: TurnSnapshot[];
  /** Per-turn snapshots of consumer expected annual CPI (capped to macro chart history). */
  expectedInflationHistory?: TurnSnapshot[];
  /** Per-turn snapshots of national GDP growth (capped at 48 = 1 game year) */
  gdpGrowthHistory: TurnSnapshot[];
  /** Mirrored from FederalBudget.economicFactors.tradeGrowth each turn (read-cache) */
  tradeGrowth?: number;
  /**
   * Background countries only: smoothed funded-trade balance pressure,
   * -0.5 (deficit) to 0.5 (surplus), written on the macro kernel tick and read
   * into the FX macro target. Absent on every other bank.
   */
  backgroundTradePressure?: number;
  /** Accumulated spread fee revenue from forex trading (40% of all spreads, home-currency pool). */
  forexRevenue?: number;
  /**
   * The 10% reserve slice of forex spread fees, stored in the currency collected
   * instead of being converted into the central bank's home currency.
   */
  spreadFeeReserveBalances?: Partial<Record<CurrencyCode, number>>;
  /**
   * Accumulated interest payments received from LOC borrowers (home currency face value).
   * Grows each turn as auto-payments are applied against arrears.
   * Combined with nationalSavingsBalance to set the 70% system LOC cap.
   */
  reserveBalance?: number;
  /** Broad deposits belonging to the unmodeled household/business economy. */
  externalBroadMoney?: number;
  /** Lifetime currency created minus currency retired by explicit monetary operations. */
  netMoneyCreatedLifetime?: number;
  /**
   * Lifetime interest paid on savings held at this central bank.
   *
   * The payer of that interest used to be nobody: accounts were credited and no
   * balance anywhere fell. It is currency creation, so it is booked as such,
   * and this line is the record of how much of the money supply is it.
   */
  savingsInterestPaidLifetime?: number;
  /** Recent QE/QT, direct-financing, and liquidity operations. */
  monetaryOperations?: import("./moneySupply").MonetaryOperationRecord[];
  /** Turn of the most recent discretionary monetary operation. */
  lastMonetaryOperationTurn?: number;
  /** Latest autonomous committee assessment, including deliberate holds. */
  lastMonetaryPolicyEvaluation?: import("./moneySupply").MonetaryPolicyEvaluation;
  /**
   * Turn of the chair's most recent forexRevenue ↔ reserveBalance reallocation.
   * Enforces a once-per-real-day (24-turn) cooldown for non-admin chairs.
   */
  lastReservePoolTransferTurn?: number;
  /**
   * Total savings held in this country's currency across all characters.
   * Maintained by savingsInterestTurn each turn. Used by inflationRecalc to
   * normalise the 12-turn net savings flow into a dimensionless pressure signal.
   */
  nationalSavingsBalance?: number;
  /**
   * Net 12-turn savings ledger flow as a percentage of effective stock (–100 to +100).
   * Same dimensionless ratio as inflation inputs, ×100 for display. Positive = net
   * withdrawals (demand-pull); negative = net deposits. Not household savings / GDP.
   * Written each turn by inflationRecalc; read by interestRateSnapshot for charting.
   */
  currentSavingsPressure?: number;
  /**
   * Discretionary monetary-policy inflation pressure (pp), summed each turn from
   * the active central-bank-governor stance + ministerial orders + emergency by
   * `processMinisterialOrders`, then read by `recalculateInflationPerTurn` and the
   * PBoC detail breakdown. Positive = easing, negative = tightening. 0 when no
   * stance/order is active.
   */
  policyInflationPressure?: number;
  /** Per-turn snapshots of the savings-flow pressure % (capped at 48 = 1 game year) */
  savingsFlowHistory?: TurnSnapshot[];
  /**
   * When true, the chair cannot adjust prime rate or use chair-only controls until cleared by an admin.
   */
  chairControlsLocked?: boolean;
  /**
   * Whether monetary policy is set by the government (head of government or the
   * finance seat) rather than by the bank's own chair/committee. Unset means
   * "use the historical default" — resolved by `isBankGovernmentControlled` in
   * `src/lib/centralBank/governance.ts` (UK pre-1997 era starts are
   * government-controlled; everyone else is independent). A
   * `central_bank_independence` bill provision writes this explicitly, and an
   * explicit value always wins over the default.
   */
  governmentControlled?: boolean;
  /**
   * When true, the next chair selection phase should attempt to propose a seated replacement
   * (mid-term resignation, admin vacate, or no-eligible-candidate retry). Omit on initial bootstrap.
   */
  vacancyAwaitingAutomaticSelection?: boolean;
  /**
   * When set, this bank is governed by an international organization rather than
   * one country. Chair nominations and economic pools span member countries.
   */
  intorgId?: string;
  /** Ring buffer of Treasury → FX reserve transfers. Capped at TREASURY_TRANSFER_HISTORY_MAX. */
  treasuryTransferHistory?: TreasuryTransferRecord[];
  /** Guards treasury â†’ reserve transfers against duplicate submits and partial failures. */
  treasuryTransferInProgressAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

// ── Credit Rating Scale ────────────────────────────────────────────────────────

export type CreditRating = "AAA" | "AA" | "A" | "BBB" | "BB" | "B" | "CCC";

/** Basis-point spread above the prime rate for each credit tier */
export const CREDIT_RATING_SPREADS: Record<CreditRating, number> = {
  AAA: 0,
  AA: 0.5,
  A: 1.5,
  BBB: 3,
  BB: 5,
  B: 8,
  CCC: 12,
};

export const CREDIT_RATINGS: CreditRating[] = ["AAA", "AA", "A", "BBB", "BB", "B", "CCC"];

/** Returns the effective interest rate for a given prime rate and credit rating */
export function getEffectiveRate(primeRate: number, creditRating: CreditRating): number {
  return Math.round((primeRate + CREDIT_RATING_SPREADS[creditRating]) * 100) / 100;
}

/** Returns the full rate scale mapping each credit rating to its effective rate */
export function getRateScale(primeRate: number): Record<CreditRating, number> {
  const scale = {} as Record<CreditRating, number>;
  for (const rating of CREDIT_RATINGS) {
    scale[rating] = getEffectiveRate(primeRate, rating);
  }
  return scale;
}
