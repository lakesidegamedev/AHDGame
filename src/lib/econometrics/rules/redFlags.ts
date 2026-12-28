/**
 * Shared balance anomaly types and pure red-flag classifiers used across the
 * law-cost ROI grid, spending elasticity sweep, and hypothesis tests.
 */

type BalanceFlagCode =
  | "DEAD_LEVER"
  | "TERRIBLE_MARGINAL_ROI"
  | "NEGATIVE_OR_INVERTED"
  | "SPENDING_SATURATED"
  | "ROUNDING_PLATEAU"
  | "CROSS_COUNTRY_SKEW"
  | "CONFOUNDED_OR_INSIGNIFICANT";

type BalanceFlagSeverity = "critical" | "warn" | "info";

export interface BalanceFlag {
  severity: BalanceFlagSeverity;
  code: BalanceFlagCode;
  subject: string;
  countryId?: string;
  metric?: string;
  summary: string;
  details: Record<string, number | string | boolean | null>;
}

export interface LawStepFlagInput {
  countryId: string;
  lawId: string;
  fromLevel: number;
  toLevel: number;
  stepCostPctGdp: number;
  stepNetCostPctGdp: number;
  stepPoints: number;
  costPctGdpPerPoint: number | null;
  costPerPointRatioVsPrev: number | null;
}

/**
 * Classifies one discrete law level step (L{k-1} -> L{k}) for dead levers,
 * inverted cost/effect, and sharply deteriorating marginal ROI.
 */
export function classifyLawStepFlags(input: LawStepFlagInput): BalanceFlag[] {
  const flags: BalanceFlag[] = [];
  const subject = `${input.countryId}:${input.lawId} L${input.fromLevel}->L${input.toLevel}`;

  if (input.stepCostPctGdp >= 0.001 && input.stepPoints <= 0.05) {
    flags.push({
      severity: "critical",
      code: "DEAD_LEVER",
      subject,
      countryId: input.countryId,
      summary: `Costs +${(input.stepCostPctGdp * 100).toFixed(3)}% GDP for only ${input.stepPoints.toFixed(2)} target pts.`,
      details: {
        fromLevel: input.fromLevel,
        toLevel: input.toLevel,
        stepCostPctGdp: input.stepCostPctGdp,
        stepPoints: input.stepPoints,
      },
    });
    return flags;
  }

  if (input.stepCostPctGdp > 0 && input.stepPoints < 0) {
    flags.push({
      severity: "critical",
      code: "NEGATIVE_OR_INVERTED",
      subject,
      countryId: input.countryId,
      summary: `Costs +${(input.stepCostPctGdp * 100).toFixed(3)}% GDP while moving target points negative (${input.stepPoints.toFixed(2)}).`,
      details: {
        stepCostPctGdp: input.stepCostPctGdp,
        stepPoints: input.stepPoints,
      },
    });
  }

  if (input.costPerPointRatioVsPrev !== null && input.costPerPointRatioVsPrev >= 2.5) {
    flags.push({
      severity: input.costPerPointRatioVsPrev >= 4 ? "critical" : "warn",
      code: "TERRIBLE_MARGINAL_ROI",
      subject,
      countryId: input.countryId,
      summary: `Cost per point jumps ${input.costPerPointRatioVsPrev.toFixed(2)}x vs prior step.`,
      details: {
        costPctGdpPerPoint: input.costPctGdpPerPoint,
        costPerPointRatioVsPrev: input.costPerPointRatioVsPrev,
        stepCostPctGdp: input.stepCostPctGdp,
        stepPoints: input.stepPoints,
      },
    });
  } else if (input.stepCostPctGdp >= 0.02 && input.stepPoints <= 2.5) {
    flags.push({
      severity: "warn",
      code: "TERRIBLE_MARGINAL_ROI",
      subject,
      countryId: input.countryId,
      summary: `Costs +${(input.stepCostPctGdp * 100).toFixed(2)}% GDP for only +${input.stepPoints.toFixed(2)} target pts.`,
      details: {
        stepCostPctGdp: input.stepCostPctGdp,
        stepPoints: input.stepPoints,
        costPctGdpPerPoint: input.costPctGdpPerPoint,
      },
    });
  }

  return flags;
}

export interface PrimaryCostEntry {
  metricId: string;
  countryId: string;
  lawId: string;
  costPctGdpPerPoint: number;
}

export interface CrossCountrySkewRow {
  metricId: string;
  minCountry: string;
  maxCountry: string;
  minCostPctGdpPerPoint: number;
  maxCostPctGdpPerPoint: number;
  ratio: number;
}

/**
 * Flags matching primary metrics whose full-range cost-per-point (% GDP / pt)
 * diverges by >= 3x across countries.
 */
export function classifyCrossCountrySkewFlags(entries: readonly PrimaryCostEntry[]): {
  rows: CrossCountrySkewRow[];
  flags: BalanceFlag[];
} {
  const byMetric = new Map<string, PrimaryCostEntry[]>();
  for (const e of entries) {
    if (!(e.costPctGdpPerPoint > 0) || !Number.isFinite(e.costPctGdpPerPoint)) continue;
    const list = byMetric.get(e.metricId) ?? [];
    list.push(e);
    byMetric.set(e.metricId, list);
  }

  const rows: CrossCountrySkewRow[] = [];
  const flags: BalanceFlag[] = [];
  for (const [metricId, list] of byMetric) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.costPctGdpPerPoint - b.costPctGdpPerPoint);
    const lo = sorted[0];
    const hi = sorted[sorted.length - 1];
    const ratio = hi.costPctGdpPerPoint / lo.costPctGdpPerPoint;
    if (ratio >= 3) {
      rows.push({
        metricId,
        minCountry: lo.countryId,
        maxCountry: hi.countryId,
        minCostPctGdpPerPoint: lo.costPctGdpPerPoint,
        maxCostPctGdpPerPoint: hi.costPctGdpPerPoint,
        ratio,
      });
      flags.push({
        severity: ratio >= 8 ? "critical" : "warn",
        code: "CROSS_COUNTRY_SKEW",
        subject: `metric:${metricId}`,
        metric: metricId,
        summary: `${hi.countryId} pays ${ratio.toFixed(1)}x more GDP% per point than ${lo.countryId}.`,
        details: {
          minCountry: lo.countryId,
          maxCountry: hi.countryId,
          minCostPctGdpPerPoint: lo.costPctGdpPerPoint,
          maxCostPctGdpPerPoint: hi.costPctGdpPerPoint,
          ratio,
        },
      });
    }
  }
  rows.sort((a, b) => b.ratio - a.ratio);
  return { rows, flags };
}

export type OutcomeRelation = "direct" | "same_category" | "indirect";

export interface SpendingStepFlagInput {
  channel: string;
  nodeId: string;
  relation?: OutcomeRelation;
  multiplier: number;
  saturation: number;
  deltaOutcome: number;
  baselineValue: number;
  efficiencyRatioVsBaseline: number | null;
  relativeOutcomePct: number | null;
  decimals: number;
  plateauRemainingGapPct: number | null;
  finalPerTurnStep: number | null;
}

/**
 * Classifies one metric response on a spending multiplier sweep against its
 * 1x baseline for saturation, dead levers, weak ROI, and rounding plateaus.
 */
export function classifySpendingStepFlags(input: SpendingStepFlagInput): BalanceFlag[] {
  const flags: BalanceFlag[] = [];
  const subject = `${input.channel}->${input.nodeId}@${input.multiplier}x`;
  const grain = Math.pow(10, -input.decimals);
  const eps = Math.max(1e-6, grain * 0.5);

  if (input.saturation >= 0.8) {
    flags.push({
      severity: input.saturation >= 0.9 ? "critical" : "warn",
      code: "SPENDING_SATURATED",
      subject,
      metric: input.nodeId,
      summary: `Channel "${input.channel}" is ${(input.saturation * 100).toFixed(1)}% saturated at ${input.multiplier}x spend.`,
      details: {
        channel: input.channel,
        multiplier: input.multiplier,
        saturation: input.saturation,
      },
    });
  }

  // Distant multi-hop indirect ripples should not trigger dead-lever or ROI flags.
  if ((input.relation ?? "direct") === "indirect") {
    return flags;
  }

  if (input.multiplier >= 1.5 && Math.abs(input.deltaOutcome) <= eps) {
    flags.push({
      severity: "critical",
      code: "DEAD_LEVER",
      subject,
      metric: input.nodeId,
      summary: `Raising "${input.channel}" to ${input.multiplier}x moves ${input.nodeId} by ${input.deltaOutcome.toFixed(4)} (<= grain ${eps}).`,
      details: {
        multiplier: input.multiplier,
        deltaOutcome: input.deltaOutcome,
        grain,
      },
    });
  } else if (
    input.multiplier >= 2 &&
    ((input.efficiencyRatioVsBaseline !== null && input.efficiencyRatioVsBaseline < 0.2) ||
      (input.relativeOutcomePct !== null && Math.abs(input.relativeOutcomePct) < 0.1))
  ) {
    flags.push({
      severity: "warn",
      code: "TERRIBLE_MARGINAL_ROI",
      subject,
      metric: input.nodeId,
      summary: `${input.multiplier}x "${input.channel}" spend yields ${
        input.efficiencyRatioVsBaseline !== null
          ? `${(input.efficiencyRatioVsBaseline * 100).toFixed(1)}% of baseline $/outcome efficiency`
          : `${(input.relativeOutcomePct ?? 0).toFixed(3)}% relative shift`
      }.`,
      details: {
        multiplier: input.multiplier,
        deltaOutcome: input.deltaOutcome,
        efficiencyRatioVsBaseline: input.efficiencyRatioVsBaseline,
        relativeOutcomePct: input.relativeOutcomePct,
      },
    });
  }

  if (
    input.plateauRemainingGapPct !== null &&
    input.plateauRemainingGapPct >= 10 &&
    input.finalPerTurnStep !== null &&
    Math.abs(input.finalPerTurnStep) < eps
  ) {
    flags.push({
      severity: "warn",
      code: "ROUNDING_PLATEAU",
      subject,
      metric: input.nodeId,
      summary: `${input.nodeId} stalled with ${input.plateauRemainingGapPct.toFixed(1)}% of target gap left (decimals=${input.decimals}).`,
      details: {
        decimals: input.decimals,
        plateauRemainingGapPct: input.plateauRemainingGapPct,
        finalPerTurnStep: input.finalPerTurnStep,
      },
    });
  }

  return flags;
}
