/**
 * Pure rules for subsidiary executive governance, alignment, incentive pay,
 * and measurable mandate KPI goals.
 *
 * Plain data in, plain data out. No database, no clock, no randomness.
 */
import type { CeoArchetype } from "@/lib/npp/ceoArchetype";
import type { CeoCompensationTier } from "@/lib/db/types/corporation";
import type {
  GroupObjective,
  MandateKpiKind,
  MandateKpiOutcome,
  MandateKpiTarget,
} from "@/lib/corporations/groups/managementTypes";

export type { CeoCompensationTier, MandateKpiKind, MandateKpiOutcome, MandateKpiTarget };

export type GovernanceGrade = "A" | "B" | "C" | "D" | "F";
export type ArchetypeMandateFit = "aligned" | "neutral" | "clash";

export const DEFAULT_CEO_ALIGNMENT = 70;
export const ALIGNMENT_HIGH_THRESHOLD = 75;
export const ALIGNMENT_LOW_THRESHOLD = 40;
export const ALIGNMENT_RESIGNATION_THRESHOLD = 20;
export const MAX_ALIGNMENT_FRICTION_OVERHEAD_PP = 2.0;

/** Base pay multiplier applied when appointing or setting target compensation. */
export const COMPENSATION_TIER_PAY_MULT: Record<CeoCompensationTier, number> = {
  austerity: 0.85,
  market: 1.0,
  incentive: 1.25,
};

interface KpiTargetBounds {
  min: number;
  max: number;
}

/** Valid numeric bounds per KPI kind (`%` for margin/dividends/stability, `+plants` for growth). */
const KPI_TARGET_BOUNDS: Record<MandateKpiKind, KpiTargetBounds> = {
  margin: { min: 0, max: 100 },
  growth: { min: 1, max: 500 },
  dividends: { min: 0, max: 100 },
  stability: { min: 0, max: 300 },
};

export function kpiTargetBounds(kind: MandateKpiKind): KpiTargetBounds {
  return KPI_TARGET_BOUNDS[kind];
}

export function clampKpiTargetValue(kind: MandateKpiKind, value: number): number {
  const { min, max } = KPI_TARGET_BOUNDS[kind];
  return clamp(value, min, max);
}

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Evaluate how well a parent mandate fits the appointed NPP CEO's archetype.
 * Matching the executive to the mission builds alignment; forcing a growth
 * archetype into a permanent capex freeze builds friction.
 */
export function archetypeMandateFit(
  archetype: CeoArchetype | null | undefined,
  objective: GroupObjective | null | undefined,
  allowInvestment: boolean | undefined
): ArchetypeMandateFit {
  if (!archetype || !objective) return "neutral";
  const capexOn = allowInvestment !== false;

  if (archetype === "innovator" || archetype === "aggressive") {
    if (
      (objective === "expansion" ||
        objective === "capacity" ||
        objective === "regional" ||
        objective === "supply") &&
      capexOn
    ) {
      return "aligned";
    }
    if ((objective === "profit" || objective === "stability") && !capexOn) {
      return "clash";
    }
    return "neutral";
  }

  if (archetype === "costCutter") {
    if (objective === "profit" || objective === "stability") return "aligned";
    if (objective === "expansion" && capexOn) return "clash";
    return "neutral";
  }

  // cautious
  if (objective === "stability" || objective === "balanced") return "aligned";
  if (objective === "expansion" && capexOn) return "clash";
  return "neutral";
}

/**
 * Advance a CEO's dynamic alignment (0 to 100) by one daily step based on
 * mandate fit, compensation tier, and gate restrictions.
 */
export function stepCeoAlignment(input: {
  current: number | undefined;
  fit: ArchetypeMandateFit;
  compensationTier?: CeoCompensationTier;
  lockedGateCount: number;
  ceoLevel: number;
}): number {
  const base = clamp(finiteOr(input.current, DEFAULT_CEO_ALIGNMENT), 0, 100);
  const tier = input.compensationTier ?? "market";
  let delta = 0;

  if (input.fit === "aligned") delta += 2;
  else if (input.fit === "clash") delta -= 3;

  if (tier === "incentive") delta += 3;
  else if (tier === "austerity") delta -= 3;

  // Senior executives chafe under heavy micromanagement (4+ blocked/ask gates).
  if (input.ceoLevel >= 6 && input.lockedGateCount >= 4) {
    delta -= 2;
  }

  // Gentle mean reversion toward neutral when nothing is pushing either way.
  if (delta === 0) {
    if (base < 65) delta = 1;
    else if (base > 75) delta = -1;
  }

  return Math.round(clamp(base + delta, 0, 100));
}

export interface CeoAlignmentEffects {
  alignment: number;
  band: "aligned" | "steady" | "friction";
  /** Scales AI operational competence (0.70 to 1.00). */
  competenceScale: number;
  /** Turns added to (positive) or shaved from (negative) non-capacity strategy review cadence. */
  strategyCadenceDelta: number;
  /** Extra management overhead margin points from executive-parent friction (0 to 2.0pp). */
  frictionOverheadPp: number;
  /** Multiplier on daily CEO track-record development speed. */
  trackRecordMult: number;
  /** Multiplier on 24-turn CEO pay demands (loyal aligned CEOs ask less; friction demands more). */
  payDemandMult: number;
  /** True when alignment is critically low and the CEO risks walking out at review. */
  resignationRisk: boolean;
}

/** Pure mechanical effects of CEO alignment and compensation tier. */
export function ceoAlignmentEffects(
  rawAlignment: number | undefined,
  compensationTier: CeoCompensationTier = "market"
): CeoAlignmentEffects {
  const alignment = clamp(finiteOr(rawAlignment, DEFAULT_CEO_ALIGNMENT), 0, 100);
  const band =
    alignment >= ALIGNMENT_HIGH_THRESHOLD
      ? "aligned"
      : alignment < ALIGNMENT_LOW_THRESHOLD
        ? "friction"
        : "steady";

  const competenceScale =
    alignment >= 50 ? 1.0 : Math.round((0.7 + 0.3 * (alignment / 50)) * 100) / 100;

  let strategyCadenceDelta = 0;
  if (compensationTier === "incentive" && alignment >= ALIGNMENT_HIGH_THRESHOLD) {
    strategyCadenceDelta = -2;
  } else if (compensationTier === "incentive" && alignment >= ALIGNMENT_LOW_THRESHOLD) {
    strategyCadenceDelta = -1;
  } else if (compensationTier === "austerity" || alignment < ALIGNMENT_LOW_THRESHOLD) {
    strategyCadenceDelta = alignment < ALIGNMENT_RESIGNATION_THRESHOLD ? 4 : 2;
  }

  const frictionOverheadPp =
    alignment >= ALIGNMENT_LOW_THRESHOLD
      ? 0
      : Math.round(
          ((ALIGNMENT_LOW_THRESHOLD - alignment) / ALIGNMENT_LOW_THRESHOLD) *
            MAX_ALIGNMENT_FRICTION_OVERHEAD_PP *
            100
        ) / 100;

  const baseTrackMult =
    compensationTier === "incentive" ? 1.35 : compensationTier === "austerity" ? 0.75 : 1.0;
  const alignTrackBonus = alignment >= ALIGNMENT_HIGH_THRESHOLD ? 0.15 : alignment < 40 ? -0.2 : 0;
  const trackRecordMult = Math.round(clamp(baseTrackMult + alignTrackBonus, 0.5, 1.5) * 100) / 100;

  const payDemandMult =
    alignment >= ALIGNMENT_HIGH_THRESHOLD ? 0.9 : alignment < ALIGNMENT_LOW_THRESHOLD ? 1.15 : 1.0;

  return {
    alignment,
    band,
    competenceScale,
    strategyCadenceDelta,
    frictionOverheadPp,
    trackRecordMult,
    payDemandMult,
    resignationRisk: alignment < ALIGNMENT_RESIGNATION_THRESHOLD,
  };
}

/** Governance rating normalization. */
export function normalizeGovernanceGrade(raw: string | null | undefined): GovernanceGrade {
  if (raw === "A" || raw === "B" || raw === "C" || raw === "D" || raw === "F") return raw;
  return "C";
}

/**
 * Derive an effective subsidiary governance grade combining stored board
 * rating, seated board oversight, reputation, and KPI governance history.
 */
export function effectiveSubsidiaryGovernanceGrade(input: {
  storedRating?: string | null;
  boardSeatsFilled?: number;
  boardSeatTotal?: number;
  boardReputation?: number;
  boardScandals?: number;
  kpisMet?: number;
  kpisMissed?: number;
}): GovernanceGrade {
  const stored = input.storedRating;
  const hasExplicitBoard =
    stored === "A" || stored === "B" || stored === "C" || stored === "D" || stored === "F";
  const baseScore = hasExplicitBoard
    ? stored === "A"
      ? 90
      : stored === "B"
        ? 76
        : stored === "C"
          ? 62
          : stored === "D"
            ? 46
            : 28
    : 65;

  const seatsTotal = Math.max(0, finiteOr(input.boardSeatTotal, 0));
  const seatsFilled = Math.max(0, finiteOr(input.boardSeatsFilled, 0));
  const boardPresenceBonus = seatsTotal > 0 && seatsFilled >= Math.ceil(seatsTotal / 2) ? 8 : 0;
  const repDelta =
    input.boardReputation != null ? clamp((input.boardReputation - 50) * 0.25, -12, 12) : 0;
  const scandalPenalty = Math.max(0, finiteOr(input.boardScandals, 0)) * 12;
  const kpiDelta = clamp(
    Math.max(0, finiteOr(input.kpisMet, 0)) * 4 - Math.max(0, finiteOr(input.kpisMissed, 0)) * 6,
    -18,
    14
  );

  const composite = clamp(
    Math.round(baseScore + boardPresenceBonus + repDelta + kpiDelta - scandalPenalty),
    0,
    100
  );
  if (composite >= 85) return "A";
  if (composite >= 70) return "B";
  if (composite >= 55) return "C";
  if (composite >= 40) return "D";
  return "F";
}

export interface GovernanceHireTerms {
  eligible: boolean;
  riskPremiumMult: number;
  tier: "preferred" | "standard" | "cautious" | "premium" | "blocked";
}

/**
 * Governance impact on recruiting and retaining elite (L8+) executives.
 * Strong boards (A/B) recruit L8+ talent at par; weak boards (D) pay a 25%
 * governance risk premium; F-rated boards cannot recruit L8+ stars at all.
 */
export function governanceHireTerms(
  grade: GovernanceGrade | string | null | undefined,
  candidateLevel: number
): GovernanceHireTerms {
  const safeGrade = normalizeGovernanceGrade(grade);
  if (candidateLevel < 8) {
    return { eligible: true, riskPremiumMult: 1.0, tier: "standard" };
  }
  if (safeGrade === "A" || safeGrade === "B") {
    return { eligible: true, riskPremiumMult: 1.0, tier: "preferred" };
  }
  if (safeGrade === "C") {
    return { eligible: true, riskPremiumMult: 1.1, tier: "cautious" };
  }
  if (safeGrade === "D") {
    return { eligible: true, riskPremiumMult: 1.25, tier: "premium" };
  }
  return { eligible: false, riskPremiumMult: 1.4, tier: "blocked" };
}

/**
 * Derive a corporation's debt-to-equity percentage from its credit-rating
 * component score (`100 - (D/E / 3) * 100`), falling back to IMF facility
 * debt over equity when credit components are absent.
 */
export function derivedDebtRatioPct(corp: {
  creditRatingComponents?: { debtToEquity?: number } | null;
  imfFacilityPrincipalOutstanding?: number;
  liquidCapital?: number;
  sharePrice?: number;
  totalShares?: number;
}): number {
  const score = corp.creditRatingComponents?.debtToEquity;
  if (typeof score === "number" && Number.isFinite(score)) {
    return Math.round(clamp(((100 - score) / 100) * 300, 0, 300) * 10) / 10;
  }
  const debt = Math.max(0, finiteOr(corp.imfFacilityPrincipalOutstanding, 0));
  if (debt <= 0) return 0;
  const equity = Math.max(
    1,
    finiteOr(corp.liquidCapital, 0) +
      Math.max(0, finiteOr(corp.sharePrice, 0) * finiteOr(corp.totalShares, 0))
  );
  return Math.round(clamp((debt / equity) * 100, 0, 300) * 10) / 10;
}

/** Suggest a concrete KPI target matching a parent objective. */
export function defaultKpiForObjective(
  objective: GroupObjective,
  turn: number,
  baseline: {
    plantCount: number;
    marginPct?: number;
    dividendRate?: number;
    debtRatioPct?: number;
  },
  id: string
): MandateKpiTarget {
  if (
    objective === "expansion" ||
    objective === "capacity" ||
    objective === "regional" ||
    objective === "supply"
  ) {
    return {
      id,
      kind: "growth",
      targetValue: 2,
      baselineValue: Math.max(0, Math.round(finiteOr(baseline.plantCount, 0))),
      startTurn: turn,
      endTurn: turn + 48,
      bonusSharePct: 3,
    };
  }
  if (objective === "profit") {
    const baseMargin = clamp(Math.round(finiteOr(baseline.marginPct, 12)), 8, 25);
    return {
      id,
      kind: "margin",
      targetValue: Math.max(15, baseMargin),
      baselineValue: baseMargin,
      startTurn: turn,
      endTurn: turn + 24,
      bonusSharePct: 3,
    };
  }
  if (objective === "stability") {
    return {
      id,
      kind: "stability",
      targetValue: 25,
      baselineValue: Math.round(clamp(finiteOr(baseline.debtRatioPct, 0), 0, 200)),
      startTurn: turn,
      endTurn: turn + 24,
      bonusSharePct: 2,
    };
  }
  return {
    id,
    kind: "margin",
    targetValue: 12,
    baselineValue: Math.round(clamp(finiteOr(baseline.marginPct, 10), -50, 100)),
    startTurn: turn,
    endTurn: turn + 24,
    bonusSharePct: 2,
  };
}

export interface KpiEvaluationMetrics {
  /** Trailing operating margin %, e.g. 16.4 for 16.4%. */
  trailingMarginPct: number;
  /** Current total operating plant levels across sectors. */
  currentPlantCount: number;
  /** Current corporate dividend payout rate (%). */
  dividendRatePct: number;
  /** Debt-to-assets or debt-to-equity ratio (%). */
  debtRatioPct: number;
  /** Trailing 24-turn profit in corporate local currency. */
  trailingProfitLocal: number;
  /** Available liquid capital above operating floor in local currency. */
  excessCashLocal: number;
  /** Current compensation tier. */
  compensationTier?: CeoCompensationTier;
}

export interface KpiEvaluationResult {
  outcome: MandateKpiOutcome;
  turnsBonus: number;
  relMarginSamplePp: number;
  alignmentDelta: number;
  boardReputationDelta: number;
  freezePayDemandUntilTurn?: number;
  forCauseRemovalUntilTurn?: number;
}

/**
 * Evaluate a Mandate KPI once `turn >= kpi.endTurn`.
 * Met KPIs promote CEO track record, lift alignment/governance, and pay an
 * optional profit-capped incentive bonus. Missed KPIs penalize track record,
 * freeze the CEO's next pay raise, and open a for-cause removal window.
 */
export function evaluateMandateKpi(
  kpi: MandateKpiTarget,
  metrics: KpiEvaluationMetrics,
  turn: number
): KpiEvaluationResult {
  const targetValue = clampKpiTargetValue(kpi.kind, kpi.targetValue);
  let actualValue = 0;
  let met = false;

  if (kpi.kind === "margin") {
    actualValue = Math.round(finiteOr(metrics.trailingMarginPct, 0) * 10) / 10;
    met = actualValue >= targetValue;
  } else if (kpi.kind === "growth") {
    actualValue = Math.round(
      finiteOr(metrics.currentPlantCount, 0) - finiteOr(kpi.baselineValue, 0)
    );
    met = actualValue >= targetValue;
  } else if (kpi.kind === "dividends") {
    actualValue = Math.round(finiteOr(metrics.dividendRatePct, 0) * 10) / 10;
    met = actualValue >= targetValue && finiteOr(metrics.trailingProfitLocal, 0) > 0;
  } else {
    // stability: keep debt ratio <= targetValue and remain solvent/non-negative cash.
    actualValue = Math.round(finiteOr(metrics.debtRatioPct, 0) * 10) / 10;
    met = actualValue <= targetValue && finiteOr(metrics.excessCashLocal, 0) >= 0;
  }

  if (met) {
    let bonusPaidLocal = 0;
    if (
      metrics.compensationTier === "incentive" &&
      (kpi.bonusSharePct ?? 0) > 0 &&
      metrics.trailingProfitLocal > 0 &&
      metrics.excessCashLocal > 0
    ) {
      const share = clamp(kpi.bonusSharePct ?? 0, 0, 5) / 100;
      bonusPaidLocal = Math.round(
        Math.min(metrics.trailingProfitLocal * share, metrics.excessCashLocal * 0.1)
      );
    }
    return {
      outcome: {
        id: kpi.id,
        kind: kpi.kind,
        status: "met",
        targetValue,
        actualValue,
        evaluatedTurn: turn,
        ...(bonusPaidLocal > 0 ? { bonusPaidLocal } : {}),
      },
      turnsBonus: 24,
      relMarginSamplePp: 1.5,
      alignmentDelta: 12,
      boardReputationDelta: 6,
    };
  }

  return {
    outcome: {
      id: kpi.id,
      kind: kpi.kind,
      status: "missed",
      targetValue,
      actualValue,
      evaluatedTurn: turn,
    },
    turnsBonus: 0,
    relMarginSamplePp: -2.0,
    alignmentDelta: -10,
    boardReputationDelta: -6,
    freezePayDemandUntilTurn: turn + 24,
    forCauseRemovalUntilTurn: turn + 24,
  };
}

/** Effect of a resolved Board `ceo_confidence` vote on an NPP CEO. */
export function boardConfidenceVoteEffect(
  approved: boolean,
  turn: number
): {
  alignmentDelta: number;
  forCauseRemovalUntilTurn?: number;
} {
  if (approved) {
    return { alignmentDelta: 10 };
  }
  return {
    alignmentDelta: -20,
    forCauseRemovalUntilTurn: turn + 24,
  };
}
