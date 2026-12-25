/**
 * Pure rules for union candidate endorsements in elections.
 *
 * Endorsements boost working-class / unionized-sector voter support proportional
 * to the union's membership strength and approval — UNLESS the endorsed
 * candidate's economic stance clashes sharply with union members, which triggers
 * an ideological mismatch backfire penalty both at the ballot box and in union
 * approval.
 */

export const UNION_ENDORSEMENT_COOLDOWN_TURNS = 12;
export const UNION_ENDORSEMENT_MAX_BOOST = 0.09;
export const UNION_ENDORSEMENT_MAX_BACKFIRE = -0.07;
export const UNION_ENDORSEMENT_MIN_MULTIPLIER = 0.9;
export const UNION_ENDORSEMENT_MAX_MULTIPLIER = 1.12;
export const UNION_ENDORSEMENT_APPROVAL_SCALE_MIN = 0.85;
export const UNION_ENDORSEMENT_APPROVAL_SCALE_MAX = 1.15;
export const UNION_ENDORSEMENT_BACKFIRE_ECONOMIC_THRESHOLD = 2.5;

const WORKING_CLASS_UNIT_TOKENS = [
  "wealth:low",
  "wealth:middle",
  "income:low",
  "income:middle",
  "education:no_college",
  "education:no_qualifications",
  "education:gcse_equivalent",
] as const;

export interface ScoreUnionEndorsementInput {
  /** Normalized union membership strength in 0..100. */
  membershipStrength: number;
  /** Union member approval in 0..100 (default 50). */
  unionApproval?: number;
  /** Endorsed candidate's economic position (-10 = far left/pro-labour, +10 = far right/laissez-faire). */
  candidateEconomicPosition: number;
}

export interface UnionEndorsementScore {
  /** Signed working-class support delta (e.g. +0.065 or -0.048). */
  effectDelta: number;
  /** Percentage points for UI display (e.g. +6.5 or -4.8). */
  effectPct: number;
  /** True when ideological mismatch triggers a voter & member backlash. */
  isBackfire: boolean;
  /** Approval cost to the union's own membership when backfiring (0 when aligned). */
  unionApprovalPenalty: number;
  label: "Aligned boost" | "Luke-warm endorsement" | "Ideological backfire";
  summary: string;
}

export interface UnionEndorsementEffectInput {
  effectDelta: number;
  isBackfire?: boolean;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Derive a bounded 0..100 membership strength score from represented locals
 * and banked organizing strength.
 */
export function computeUnionMembershipStrength(args: {
  totalWorkers: number;
  avgUnionization: number;
  unionStrength?: number;
}): number {
  const workers = Math.max(0, Number.isFinite(args.totalWorkers) ? args.totalWorkers : 0);
  const density = clamp(args.avgUnionization, 0, 100);
  const banked = Math.max(
    0,
    Number.isFinite(args.unionStrength ?? 0) ? (args.unionStrength ?? 0) : 0
  );

  const densityPart = density * 0.6;
  const scalePart = Math.min(25, Math.sqrt(workers / 1000) * 5);
  const orgPart = Math.min(15, banked / 20);
  return Math.round(clamp(densityPart + scalePart + orgPart, 5, 100) * 10) / 10;
}

/**
 * Score a union's endorsement of a specific candidate based on union strength,
 * union approval, and ideological alignment on the economic axis.
 */
export function scoreUnionCandidateEndorsement(
  input: ScoreUnionEndorsementInput
): UnionEndorsementScore {
  const strength = clamp(input.membershipStrength, 5, 100);
  const approval = clamp(input.unionApproval ?? 50, 0, 100);
  const econ = clamp(input.candidateEconomicPosition, -10, 10);

  const powerFactor = (strength / 100) * (0.6 + 0.4 * (approval / 100));

  let rawDelta: number;
  let isBackfire = false;
  let unionApprovalPenalty = 0;
  let label: UnionEndorsementScore["label"];

  if (econ <= 0) {
    // Pro-labour / left-economic candidates receive full aligned boost
    const alignment = 0.45 + (Math.abs(econ) / 10) * 0.55;
    rawDelta = powerFactor * alignment * UNION_ENDORSEMENT_MAX_BOOST;
    label = "Aligned boost";
  } else if (econ <= UNION_ENDORSEMENT_BACKFIRE_ECONOMIC_THRESHOLD) {
    // Moderate center-right candidates get a small, tapering endorsement lift
    const taper = 1 - econ / UNION_ENDORSEMENT_BACKFIRE_ECONOMIC_THRESHOLD;
    rawDelta = powerFactor * 0.35 * taper * UNION_ENDORSEMENT_MAX_BOOST;
    label = "Luke-warm endorsement";
  } else {
    // Sharp economic mismatch triggers working-class & rank-and-file backfire
    const mismatch = clamp(
      (econ - UNION_ENDORSEMENT_BACKFIRE_ECONOMIC_THRESHOLD) /
        (10 - UNION_ENDORSEMENT_BACKFIRE_ECONOMIC_THRESHOLD),
      0,
      1
    );
    rawDelta = -powerFactor * (0.25 + 0.75 * mismatch) * Math.abs(UNION_ENDORSEMENT_MAX_BACKFIRE);
    isBackfire = true;
    unionApprovalPenalty = Math.round(clamp(2 + mismatch * 6, 2, 8) * 10) / 10;
    label = "Ideological backfire";
  }

  const effectDelta =
    Math.round(
      clamp(rawDelta, UNION_ENDORSEMENT_MAX_BACKFIRE, UNION_ENDORSEMENT_MAX_BOOST) * 10000
    ) / 10000;
  const effectPct = Math.round(effectDelta * 1000) / 10;

  const summary = isBackfire
    ? `Ideological mismatch: rank-and-file backlash produces ${effectPct.toFixed(1)}% working-class drag and -${unionApprovalPenalty.toFixed(1)} union approval.`
    : effectPct > 0
      ? `Union mobilization boosts working-class voter support by +${effectPct.toFixed(1)}%.`
      : "Neutral reception among working-class voters.";

  return {
    effectDelta,
    effectPct,
    isBackfire,
    unionApprovalPenalty,
    label,
    summary,
  };
}

/**
 * Check whether an electorate unit id represents a working-class / non-college
 * census bucket that responds directly to union candidate endorsements.
 */
export function isWorkingClassUnitId(unitId: string): boolean {
  const lower = unitId.toLowerCase();
  return WORKING_CLASS_UNIT_TOKENS.some((token) => lower.includes(token));
}

/**
 * Scale a union endorsement's mobilization delta by the endorsing union's live
 * member approval (0..100). Centered at 50 (neutral 1.0x), bounded to
 * [0.85, 1.15]. Returns 1.0 when approval is absent or non-finite.
 */
export function unionApprovalMobilizationMultiplier(approval?: number): number {
  if (typeof approval !== "number" || !Number.isFinite(approval)) return 1;
  const clamped = Math.max(0, Math.min(100, approval));
  const mult = 1 + ((clamped - 50) / 50) * 0.15;
  return clamp(mult, UNION_ENDORSEMENT_APPROVAL_SCALE_MIN, UNION_ENDORSEMENT_APPROVAL_SCALE_MAX);
}

/**
 * Compute the bounded per-unit vote-weight multiplier for a candidate's union
 * endorsements in a general election.
 */
export function computeUnionEndorsementUnitMultiplier(
  endorsements: readonly UnionEndorsementEffectInput[] | undefined,
  unitId: string
): number {
  if (!endorsements || endorsements.length === 0) return 1;
  const bucketWeight = isWorkingClassUnitId(unitId) ? 1.0 : 0.35;
  let totalDelta = 0;
  for (const endorsement of endorsements) {
    if (!Number.isFinite(endorsement.effectDelta)) continue;
    totalDelta += endorsement.effectDelta * bucketWeight;
  }
  return clamp(1 + totalDelta, UNION_ENDORSEMENT_MIN_MULTIPLIER, UNION_ENDORSEMENT_MAX_MULTIPLIER);
}
