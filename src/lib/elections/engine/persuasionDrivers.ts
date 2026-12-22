/**
 * `persuasion_drivers(P_j vs P_i)` -- captures party-level incumbency
 * persuasion that moves marginal voters from P_i toward P_j in a general
 * election.
 *
 * Returns a signed contribution in `[-1, +1]`:
 *   - positive: P_j has an incumbency advantage over P_i
 *   - negative: P_i defends or holds an incumbency advantage
 *
 * Support (`0.6x` to `1.4x`), demographic ideology fit, and campaign resources
 * (ads, offices, canvassing) act directly on vote weights and turnout rather
 * than distorting cross-party switching.
 */

import { clamp } from "@/lib/numeric/rules";
import { executiveIncumbencyBudget } from "@/lib/government/rules/accountability";
import type { EnrichedCandidate, DistributeVotesOptions } from "./types";

/**
 * Per-driver budget for incumbency switching.
 */
export const INCUMBENCY_BUDGET = 0.1 as const;

/**
 * Approval pivot for the executive incumbency curve, set to `BASE_APPROVAL`
 * so a race with no resolved approval lands on the neutral seat-share
 * fallback. `executiveIncumbencyBudget` derives the shield above it and
 * drag below it.
 */
// Pivot: approval an incumbent must clear to earn a shield (below it, a drag).
// Held below the live national mean so most incumbents still get a smaller
// shield and only the weakest (~44-46) tip into mild drag.
const INCUMBENCY_APPROVAL_PIVOT = 46 as const;
export const INCUMBENCY_SHIELD_MAX = 0.1 as const;

/**
 * Single-seat legislative (US Senate) incumbency: a flat, officeholder-based
 * shield that decays with the sitting senator's consecutive terms to a
 * permanent floor. Excludes favorability/approval (priced into the election
 * math elsewhere) and never becomes a drag.
 */
const LEGISLATIVE_INCUMBENCY_SHIELD = 0.06 as const; // flat +6 pts
const LEGISLATIVE_TENURE_FATIGUE_PER_TERM = 0.01 as const; // −1 pt / term beyond first
const LEGISLATIVE_INCUMBENCY_MIN = 0.01 as const; // permanent +1 pt floor

/**
 * Signed incumbency budget as a function of the sitting executive's approval.
 * Returns `INCUMBENCY_BUDGET` (the flat fallback) when approval is missing /
 * NaN, so callers that don't supply approval are unaffected.
 */
export function approvalAdjustedIncumbencyBudget(
  approval: number | undefined,
  /**
   * Pivot override, for A/B calibration runs only. Production passes nothing
   * and gets {@link INCUMBENCY_APPROVAL_PIVOT}. Threaded from
   * `DistributeVotesOptions.incumbencyApprovalPivot` so the replay harness can
   * sweep the pivot without patching the constant.
   */
  pivotOverride?: number
): number {
  if (approval == null || !Number.isFinite(approval)) return INCUMBENCY_BUDGET;
  const pivot =
    pivotOverride != null && Number.isFinite(pivotOverride)
      ? pivotOverride
      : INCUMBENCY_APPROVAL_PIVOT;
  return executiveIncumbencyBudget(approval, pivot);
}

/**
 * Incumbency driver. For single-winner executive own-races (approval
 * supplied) it is a full-magnitude directional shield/drag scaled by the
 * sitting executive's approval; otherwise defenders with larger prior
 * seat-share defend more.
 *
 * US Senate single-seat races use the dedicated `legislativeIncumbentPartyId`
 * flat-shield branch and never reach the seat-share fallback. For
 * proportional / multi-seat races the map carries each party's last-cycle
 * seat-share so lift / drag scales with how much each party is defending.
 *
 * Returns 0 when no map is supplied (first-ever race, open seat, missing
 * data).
 */
function incumbencyDriver(
  pj: string,
  pi: string,
  options: DistributeVotesOptions | undefined
): number {
  // Single-winner executive own-race: full-magnitude directional shield/drag
  // scaled by the sitting executive's approval. The incumbent party gets the
  // signed budget; its challengers get the negation; bystander pairs neutral.
  const incumbentPartyId = options?.incumbentPartyId;
  if (incumbentPartyId != null) {
    // Approval shield/drag (capped). The incumbent gets it, its challengers the
    // negation. Party-tenure "time for a change" is NOT applied here: it is
    // priced by the economic referendum's penalty-side multiplier
    // (`economicReferendum.ts`), which acts on national vote share directly
    // instead of on the thin persuadable slice this driver peels.
    const net = approvalAdjustedIncumbencyBudget(
      options?.incumbentApproval,
      options?.incumbencyApprovalPivot
    );
    if (pj === incumbentPartyId) return net;
    if (pi === incumbentPartyId) return -net;
    return 0;
  }

  // Single-seat legislative own-race (US Senate): a flat directional shield for
  // the sitting officeholder, decaying with tenure to a +1pt floor. Set only
  // when the incumbent is actually running; open seats leave it unset → the
  // seat-share fallback / 0 applies. Takes precedence over the seat-share map.
  const legislativeIncumbentPartyId = options?.legislativeIncumbentPartyId;
  if (legislativeIncumbentPartyId != null) {
    const terms = options?.legislativeIncumbentTenureTerms ?? 1;
    const net = Math.max(
      LEGISLATIVE_INCUMBENCY_MIN,
      LEGISLATIVE_INCUMBENCY_SHIELD - LEGISLATIVE_TENURE_FATIGUE_PER_TERM * Math.max(0, terms - 1)
    );
    if (pj === legislativeIncumbentPartyId) return net;
    if (pi === legislativeIncumbentPartyId) return -net;
    return 0;
  }

  // Fallback (legislatures, primaries, missing data): prior-cycle seat-share
  // weighted, ±INCUMBENCY_BUDGET at full single-seat margin.
  const shareMap = options?.incumbentSeatShareByParty;
  if (!shareMap) return 0;
  const shareJ = shareMap.get(pj) ?? 0;
  const shareI = shareMap.get(pi) ?? 0;
  return (shareJ - shareI) * INCUMBENCY_BUDGET;
}

/**
 * Aggregated `persuasion_drivers(P_j vs P_i)`. Returns a signed
 * contribution in `[-1, +1]` driven by incumbency position and performance.
 */
export function persuasionDrivers(
  pj: string,
  pi: string,
  enriched: EnrichedCandidate[],
  options?: DistributeVotesOptions
): number {
  return buildPersuasionDriver(enriched, options)(pj, pi);
}

export function buildPersuasionDriver(
  enriched: EnrichedCandidate[],
  options?: DistributeVotesOptions
): (pj: string, pi: string) => number {
  void enriched;
  return (pj, pi) => clamp(incumbencyDriver(pj, pi, options), -1, 1);
}

/**
 * Labeled per-component breakdown of `persuasion_drivers(P_j vs P_i)`.
 * Pure presentational output -- engine consumes the scalar aggregate via
 * `persuasionDrivers()`, the UI consumes this typed list to render named
 * bars in `PersuasionDrivers.tsx`.
 */
export interface PersuasionDriverComponent {
  /** Display label. Matches the `PersuasionDriver.label` type used by UI. */
  label: string;
  /** Signed contribution in percentage points, scaled from internal [-1, +1]. */
  contributionPct: number;
}

export function getPersuasionDriverBreakdown(
  pj: string,
  pi: string,
  enriched: EnrichedCandidate[],
  options?: DistributeVotesOptions
): PersuasionDriverComponent[] {
  void enriched;
  const scale = 100;
  return [{ label: "Incumbency", contributionPct: incumbencyDriver(pj, pi, options) * scale }];
}
