import type { NationalCrisisApproval } from "@/lib/approval/nationalCrisisApproval";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { ActiveModifier } from "../../utils/approvalModifiers";

/**
 * Country-level government approval rating.
 *
 * One document per country, updated each turn.
 *
 * Source is "aggregate": regional outcomes plus national-only conditions,
 * rather than an individual politician's favorability.
 *
 * The `history` array keeps the last 20 turns for charting.
 */
export interface GovernmentApproval {
  /** Country ID — used as the document _id */
  _id: CountryId;
  countryId: CountryId;
  /** 0–100: percentage of population approving the government */
  approvalRating: number;
  /** Unclamped score keeps compensating decisions reversible at 0 and 100. */
  approvalRawRating?: number;
  /** Durable additive decisions, kept separate from recomputed performance. */
  approvalAdjustment?: number;
  nationalCrisisApproval?: NationalCrisisApproval;
  /** Turn national goals last paid approval; a repeated turn pays nothing. */
  nationalGoalsPaidTurn?: number;
  /** Atomic country snapshot receipt; repeat runs do not advance smoothing. */
  lastSnapshotTurn?: number;
  /** Political base and regional contribution consumed by this snapshot. */
  approvalBase?: number;
  /** Regional performance before national-only effects, including clamp information. */
  stateAverage?: number;
  activeRegionalModifiers?: import("@/lib/utils/approvalModifiers").ActiveModifier[];

  /** 0–100: percentage of population disapproving (computed as 100 − approvalRating) */
  disapprovalRating: number;
  /** approvalRating − disapprovalRating (can be negative) */
  netApproval: number;
  /**
   * How this value is derived each turn. Conceptually corresponds to
   * `getApprovalSourceForCountry(countryId)` (derived from
   * `CountryConfig.governmentType`); `"aggregate"` is retained for
   * backward compatibility with historical documents.
   */
  source: "president_favorability" | "pm_favorability" | "aggregate";
  /**
   * Who led the government at the last snapshot (character id, or `npp:<id>`),
   * `null` while the seat was vacant. Absent before tracking began.
   */
  headOfGovernmentKey?: string | null;
  /**
   * Turn that head took office, which times the public expectations ramp. `null`
   * when unknown (head already in office when tracking began), which keeps the
   * full drag.
   */
  headOfGovernmentSinceTurn?: number | null;
  /** Durable idempotency witnesses for funded country-event effect replay. */
  appliedEventEffects?: string[];
  /** Crisis approval writes already applied here, so a repeated write is a no-op. */
  appliedCrisisEffects?: string[];
  /** Turn-by-turn history (most recent last, capped at 20 entries) */
  history: Array<{
    turn: number;
    approval: number;
    net: number;
    /** Regional average that turn, so the rest of the move is national adjustments. */
    stateAverage?: number;
    /** Why this turn moved when the cause is not a game effect, e.g. a correction. */
    note?: string;
  }>;
  /**
   * The war block's applied total as of the last snapshot: the sum of the war
   * chips, nothing more. Every term is a slow integrator or bounded and
   * recomputed, so the block has nothing that can jump.
   *
   * Diagnostics only, read by nothing. Snapshot release of a non-playable
   * belligerent's document keys off `warExhaustion` instead: this total rounds
   * to a tenth for display and reads zero while residue is still healing.
   */
  warApprovalTotal?: number;
  /**
   * War exhaustion, as a running integrator rather than a function of the
   * current war's clock.
   *
   * Moves one point per in-game year: down while the country is fighting, up
   * toward a ceiling of zero while it is at peace. Persisted BECAUSE it outlives
   * its war. Ending a war and immediately starting another used to reset
   * exhaustion to its opening +1, so a government could fight continuously and
   * never pay for it; the residue now carries across and the rally on entry is
   * capped at +1 rather than granted outright.
   *
   * Absent means "never scored". The first snapshot of a country already at war
   * seeds this from the original closed-form curve, so nothing jumps the day it
   * ships and no backfill script is needed.
   */
  warExhaustion?: number;
  /**
   * The conflict `warExhaustion` was last accrued against.
   *
   * The rally on entering a new war keys on this changing, rather than on
   * `turnsSinceEntry === 0`: a turn the snapshot did not run for this country
   * would otherwise swallow the transition silently, and ending one war and
   * opening another on the same turn would be missed entirely.
   */
  warExhaustionConflictId?: string | null;
  /**
   * The national modifiers behind `approvalRating`, as of the last snapshot.
   *
   * Stored rather than recomputed because the providers behind them are async
   * and read conflicts, personnel and org state — work that belongs in the turn
   * phase, not in a page render. Readers show these beside the stored rating.
   */
  activeNationalModifiers?: ActiveModifier[];
  /** Why the rating moved at the last snapshot; null after a gap in snapshots. */
  lastMove?: import("@/lib/approval/rules/approvalMove").TurnMove | null;
  updatedAt: Date;
}
