import type { ObjectId } from "mongodb";
import type { PolicyPositions } from "./character";
import type { OfficeType, LineOfCreditState } from "./character";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { OperatingSectorType } from "../../constants/corporations";

export interface NPPPersonality {
  loyalty: number;
  ambition: number;
  stubbornness: number;
}

/**
 * One sector's line in an NPP's CEO track record (NPP engine 6). Sampled once a
 * game day for every NPP running a company with operating sectors in that lane.
 */
export interface NppCeoSectorRecord {
  /** Turns observed running a company in this lane. Capped at CEO_RECORD_MAX_TURNS. */
  turns: number;
  /**
   * Turn-weighted mean of the company's operating margin minus its sector
   * peers' (same country, same lane, other companies), in percentage points.
   * Currency-neutral. Clamped to plus or minus CEO_RECORD_REL_CLAMP_PP.
   */
  relMarginPp: number;
  /** Turn of the last sample, so a replayed record pass is a no-op. */
  lastTurn: number;
  /** Cumulative parent/board mandate KPI goals achieved in this lane. */
  kpisMet?: number;
  /** Cumulative parent/board mandate KPI goals missed in this lane. */
  kpisMissed?: number;
}

/**
 * Per-NPP CEO track record keyed by operating lane. Bounded by the number of
 * operating lanes; there is no per-tenure list. See
 * `src/lib/nppAutonomy/v6/rules/ceoTrackRecord.ts`.
 */
export type NppCeoTrackRecord = Partial<Record<OperatingSectorType, NppCeoSectorRecord>>;

export type NppMemoryKind =
  | "hard_whip_strain"
  | "cabinet_fired"
  | "cabinet_appointed"
  | "party_expelled"
  | "deal_kept"
  | "deal_broken"
  | "endorsed_ally"
  | "primary_rival"
  | "bill_ally"
  | "self_interested_vote"
  | "sector_ally";

export type NppMemoryActorKind = "character" | "party" | "npp";

/**
 * Compact political memory entry stored on an NPP (NPP engine 7).
 * Bounded to NPP_MEMORY_MAX_EVENTS entries; decay is computed at read time
 * from `currentTurn - turn` so memory adds zero periodic turn writes.
 */
export interface NppMemoryEvent {
  kind: NppMemoryKind;
  actorKind: NppMemoryActorKind;
  /** Stringified characterId, party sequentialId, or nppId. */
  actorId: string;
  /** Signed emotional weight (-30 to +30) at the turn it occurred. */
  weight: number;
  /** Turn when this event happened. */
  turn: number;
  /** Short plain-English description shown on the NPP profile. */
  summary: string;
}

export type NPPGender = "male" | "female";
export type NPPEthnicity = "white" | "black" | "hispanic" | "asian" | "other";

export interface NPP {
  /** Serializes party-affiliated admissions against a party transfer. */
  partyAdmissionRevision?: number;
  /** Most recent party change, measured in game turns. */
  lastPartySwitchTurn?: number;
  /** Immutable document IDs of parties that expelled this politician. */
  expelledFromParties?: string[];
  impeachmentFilingRevision?: number;
  /** Original turn whose stance drift is already reflected in the policy vector. */
  lastStanceDriftTurn?: number;
  /** Last turn charged for a business-interest-decided legislative ballot. */
  businessInterestVotePenaltyTurn?: number;
  _id: ObjectId;
  countryId?: CountryId;
  name: string;
  /**
   * Calendar birth year. Absent on legacy rows, which are exempt from
   * age-based mortality until healed. Age in game years =
   * gameState.currentYear - birthYear.
   */
  birthYear?: number | null;
  gender?: NPPGender;
  ethnicity?: NPPEthnicity;
  homeState: string;
  avatarUrl?: string;
  politicalInfluence: number;
  favorability: number;
  /** Last corporation-turn editorial favorability receipt, for replay safety. */
  mediaEditorialLastAppliedTurn?: number;
  policies: PolicyPositions;
  party: string;
  currentOffice: OfficeType | null;
  /**
   * Seed provenance: the `HistoricalSeat.officeType` this NPP was created FOR by
   * `seedFromSeats`. NOT an office held — it is set in `"priors"` mode too, where
   * `currentOffice` is deliberately `null` because the founding election has yet
   * to seat anyone.
   *
   * Exists so a roster seed can tell "this chamber was already seeded" from "this
   * chamber is empty" and converge on a re-run. In `"winners"` mode the seated
   * `electedOfficials` carry that signal already; in `"priors"` mode they do not
   * exist by construction, and the NPP itself records nothing else that
   * identifies a chamber — `homeState` is shared across a country's chambers and
   * the generated `name` is random, so neither can key a re-run. Absent on NPPs
   * from every other creation path (runtime generation, admin spawn).
   */
  seededForOfficeType?: string;
  /**
   * Executive terms counted toward the country's `executiveTermLimit`, keyed
   * by country. Seeded from a roster's `priorExecutiveTerms` for a real
   * incumbent already in a later term, and incremented each time the NPP is
   * elected to the executive (founding and acting terms excluded, as for
   * players). Absent = no terms served.
   */
  executiveTermsServed?: Partial<Record<CountryId, number>>;
  /** Election whose win last incremented `executiveTermsServed` (replay guard). */
  lastExecutiveTermElectionId?: string;
  personality: NPPPersonality;
  generatedAt: Date;
  retiredAt: Date | null;
  influenceState?: {
    lastInfluencedTurn?: number;
    totalTimesInfluenced: number;
  };
  electionCooldowns?: Record<string, string>;
  /**
   * Per-group approval modifiers (-100 to +100), keyed on Layer-1 census
   * buckets (`"education:no_college"`).
   *
   * Applied as: effectiveFavorability = favorability + approval * 0.5
   * Decays 0.5% per turn toward 0.
   */
  bucketApprovals?: Record<string, number>;
  createdAt: Date;
  updatedAt: Date;
  /** Sequential ID for stable URLs (e.g., /politicians/npp/1) */
  sequentialId?: number;
  /** Campaign funds for NPP economic actions (starts at 0) */
  funds?: number;
  /**
   * V3 full-agency finance: per-currency holdings mirroring the player
   * `Character.currencyBalances` shape so the savings/portfolio turn phases can
   * service NPPs through the same field paths. NPPs have no `campaign` bucket
   * here (their campaign war chest is the flat `funds` field); this carries
   * personal wealth, savings (APY), and the interest accrual buckets.
   * Gated by nppAutonomyLevel v3.
   */
  currencyBalances?: {
    /** Personal wealth per currency — missing keys treated as 0 */
    personal?: Partial<Record<CurrencyCode, number>>;
    /** Savings per currency — APY tied to that currency's national prime rate */
    savings?: Partial<Record<CurrencyCode, number>>;
    /** Cumulative interest credited to savings, per currency (lifetime) */
    interestEarned?: Partial<Record<CurrencyCode, number>>;
    /** Per-turn accrued interest not yet quarterly-credited to savings */
    pendingSavingsInterest?: Partial<Record<CurrencyCode, number>>;
  };
  /**
   * V3 full-agency finance: multi-currency line of credit, same shape as the
   * player field so `lineOfCreditTurn` can service NPPs. Gated by v3.
   */
  lineOfCredit?: LineOfCreditState;
  /** Cash ledger, in index-fund anchor units, reserved for passive fund subscriptions */
  nppInvestmentCashAnchor?: number;
  /** Last turn when the passive fund investment budget was accrued */
  lastIndexFundInvestmentTurn?: number;
  /** Donor base level (starts at 1 so NPPs draw a small donor income from spawn) */
  donorBaseLevel?: number;
  /** Action point pool, cap 100 (starts at 0) */
  actionPoints?: number;
  /** Turn when actions were last processed */
  lastActionProcessedTurn?: number;
  /** Patreon profile border key */
  borderKey?: string | null;
  /** Patreon highlight color for tintable borders */
  tintColor?: string | null;
  /**
   * Caucus / faction this NPP belongs to. Null = unaffiliated.
   * Caucuses are a national-only structure — see `Caucus` in db/types/caucus.ts.
   * Set/cleared via the caucus membership APIs; reads should normally go through
   * the `caucusMemberships` collection, but this denormalized field exists for
   * fast roster filtering and faction-grouped views without a join.
   */
  factionId?: ObjectId | null;
  /**
   * NPP engine 6: results as a company CEO, by operating lane. Written by the
   * daily record pass at every autonomy level (bookkeeping only); read only by
   * v6 CEO selection. Absent until the NPP has run a company.
   */
  ceoTrackRecord?: NppCeoTrackRecord;
  /** Technocrat NPPs are excluded from election entry, bill voting, action AI, and fund generation. */
  isTechnocrat?: boolean;
  technocratRole?: string;
  /**
   * NPP engine 7: compact bounded ledger of notable political events
   * (max 10 entries, decayed at read time). Absent until engine 7 records an event.
   */
  politicalMemory?: NppMemoryEvent[];
}

export interface NPPDisplay {
  id: string;
  name: string;
  party: string;
  homeState: string;
  currentOffice: string;
  avatarUrl?: string;
  politicalInfluence: number;
  favorability: number;
  isNPP: true;
}
