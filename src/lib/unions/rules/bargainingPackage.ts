/**
 * Pure rules for multi-lever collective bargaining packages.
 *
 * Expands wage + pension bargaining with structured non-wage workplace levers:
 * - `benefitsTier`: healthcare & paid time off ("basic" | "standard" | "comprehensive")
 * - `workweekHours`: weekly shift cap (32 to 48 hours; default 40)
 * - `severanceWeeks`: severance protection on layoffs (0 to 12 weeks; default 2)
 *
 * Provides transparent cost, worker morale, productivity, and total-package
 * value math so unions and employers can trade wage demands against workplace
 * protections, and mediation evaluates and splits the full package honestly.
 */

export const BENEFITS_TIERS = ["basic", "standard", "comprehensive"] as const;
export type BenefitsTier = (typeof BENEFITS_TIERS)[number];

export const DEFAULT_BENEFITS_TIER: BenefitsTier = "standard";
export const WORKWEEK_HOURS_MIN = 32;
export const WORKWEEK_HOURS_MAX = 48;
export const DEFAULT_WORKWEEK_HOURS = 40;
export const SEVERANCE_WEEKS_MIN = 0;
export const SEVERANCE_WEEKS_MAX = 12;
export const DEFAULT_SEVERANCE_WEEKS = 2;

export interface NonWageBargainingLevers {
  benefitsTier?: BenefitsTier;
  workweekHours?: number;
  severanceWeeks?: number;
}

export interface NormalizedBargainingLevers {
  benefitsTier: BenefitsTier;
  workweekHours: number;
  severanceWeeks: number;
}

export interface BargainingPackageEvaluation {
  levers: NormalizedBargainingLevers;
  /** Multiplier applied to effective labor cost relative to baseline standard package (e.g. 1.07). */
  laborCostMultiplier: number;
  /** Signed percent change in effective labor cost vs standard package (e.g. +7.0). */
  laborCostDeltaPct: number;
  /** Signed worker morale / satisfaction score delta (roughly -12 to +18). */
  moraleDelta: number;
  /** Productivity multiplier from rested hours & healthcare/PTO vs fatigue (e.g. 1.035 or 0.94). */
  productivityMultiplier: number;
  /** Signed percent change in productivity vs baseline (e.g. +3.5). */
  productivityDeltaPct: number;
  /** Combined wage-equivalent compensation value (wageLevel + pension + non-wage levers). */
  totalPackageValueIndex: number;
}

const BENEFITS_TIER_INDEX: Record<BenefitsTier, number> = {
  basic: 0,
  standard: 1,
  comprehensive: 2,
};

const BENEFITS_COST_DELTA: Record<BenefitsTier, number> = {
  basic: -0.04,
  standard: 0,
  comprehensive: 0.07,
};

const BENEFITS_MORALE_DELTA: Record<BenefitsTier, number> = {
  basic: -4,
  standard: 0,
  comprehensive: 6,
};

const BENEFITS_PRODUCTIVITY_DELTA: Record<BenefitsTier, number> = {
  basic: -0.02,
  standard: 0,
  comprehensive: 0.03,
};

export function isValidBenefitsTier(value: unknown): value is BenefitsTier {
  return value === "basic" || value === "standard" || value === "comprehensive";
}

export function normalizeBargainingLevers(
  levers?: NonWageBargainingLevers
): NormalizedBargainingLevers {
  const benefitsTier = isValidBenefitsTier(levers?.benefitsTier)
    ? levers.benefitsTier
    : DEFAULT_BENEFITS_TIER;
  const workweekHours =
    typeof levers?.workweekHours === "number" && Number.isFinite(levers.workweekHours)
      ? Math.max(WORKWEEK_HOURS_MIN, Math.min(WORKWEEK_HOURS_MAX, Math.round(levers.workweekHours)))
      : DEFAULT_WORKWEEK_HOURS;
  const severanceWeeks =
    typeof levers?.severanceWeeks === "number" && Number.isFinite(levers.severanceWeeks)
      ? Math.max(
          SEVERANCE_WEEKS_MIN,
          Math.min(SEVERANCE_WEEKS_MAX, Math.round(levers.severanceWeeks))
        )
      : DEFAULT_SEVERANCE_WEEKS;
  return { benefitsTier, workweekHours, severanceWeeks };
}

export function validateNonWageBargainingLevers(
  levers: NonWageBargainingLevers
): { ok: true } | { ok: false; error: string } {
  if (levers.benefitsTier !== undefined && !isValidBenefitsTier(levers.benefitsTier)) {
    return {
      ok: false,
      error: "Benefits tier must be basic, standard, or comprehensive.",
    };
  }
  if (
    levers.workweekHours !== undefined &&
    (!Number.isInteger(levers.workweekHours) ||
      levers.workweekHours < WORKWEEK_HOURS_MIN ||
      levers.workweekHours > WORKWEEK_HOURS_MAX)
  ) {
    return {
      ok: false,
      error: `Workweek cap must be a whole number between ${WORKWEEK_HOURS_MIN} and ${WORKWEEK_HOURS_MAX} hours.`,
    };
  }
  if (
    levers.severanceWeeks !== undefined &&
    (!Number.isInteger(levers.severanceWeeks) ||
      levers.severanceWeeks < SEVERANCE_WEEKS_MIN ||
      levers.severanceWeeks > SEVERANCE_WEEKS_MAX)
  ) {
    return {
      ok: false,
      error: `Severance protection must be a whole number between ${SEVERANCE_WEEKS_MIN} and ${SEVERANCE_WEEKS_MAX} weeks.`,
    };
  }
  return { ok: true };
}

/**
 * Compute cost, morale, productivity, and combined compensation value for a
 * collective bargaining package.
 */
export function evaluateBargainingPackage(args: {
  wageLevel: number;
  pensionContributionRate?: number;
  benefitsTier?: BenefitsTier;
  workweekHours?: number;
  severanceWeeks?: number;
}): BargainingPackageEvaluation {
  const levers = normalizeBargainingLevers(args);
  const hoursDelta = DEFAULT_WORKWEEK_HOURS - levers.workweekHours; // positive = shorter week
  const severanceDelta = levers.severanceWeeks - DEFAULT_SEVERANCE_WEEKS;

  // Shorter hours raise unit labor cost slightly; longer hours save slightly.
  const hoursCostDelta = hoursDelta >= 0 ? hoursDelta * 0.012 : hoursDelta * 0.008;
  const severanceCostDelta = severanceDelta * 0.004;
  const rawCostMult =
    1 + BENEFITS_COST_DELTA[levers.benefitsTier] + hoursCostDelta + severanceCostDelta;
  const laborCostMultiplier = Math.round(Math.max(0.85, Math.min(1.25, rawCostMult)) * 1000) / 1000;
  const laborCostDeltaPct = Math.round((laborCostMultiplier - 1) * 1000) / 10;

  // Morale rises with strong benefits, shorter weeks, and severance protection.
  const moraleDelta =
    Math.round(
      (BENEFITS_MORALE_DELTA[levers.benefitsTier] + hoursDelta * 1.1 + severanceDelta * 0.75) * 10
    ) / 10;

  // Rested workers (36-38h) boost productivity up to +4%; overwork (>40h) causes fatigue drag.
  const hoursProductivityDelta =
    hoursDelta >= 0 ? Math.min(0.04, hoursDelta * 0.0085) : Math.max(-0.06, hoursDelta * 0.0075);
  const rawProdMult = 1 + BENEFITS_PRODUCTIVITY_DELTA[levers.benefitsTier] + hoursProductivityDelta;
  const productivityMultiplier =
    Math.round(Math.max(0.9, Math.min(1.08, rawProdMult)) * 1000) / 1000;
  const productivityDeltaPct = Math.round((productivityMultiplier - 1) * 1000) / 10;

  // Total worker-perceived package value: wage + pension + non-wage wage-equivalent.
  const wage = Number.isFinite(args.wageLevel) ? Math.max(0, args.wageLevel) : 1;
  const pension =
    typeof args.pensionContributionRate === "number" &&
    Number.isFinite(args.pensionContributionRate)
      ? Math.max(0, args.pensionContributionRate)
      : 0;
  const nonWageWageEquivalent = (laborCostMultiplier - 1) * 0.75 + (moraleDelta / 100) * 0.5;
  const totalPackageValueIndex =
    Math.round((wage * (1 + pension) + nonWageWageEquivalent) * 1000) / 1000;

  return {
    levers,
    laborCostMultiplier,
    laborCostDeltaPct,
    moraleDelta,
    productivityMultiplier,
    productivityDeltaPct,
    totalPackageValueIndex,
  };
}

/**
 * Split non-wage levers honestly during government mediation using the same
 * leverage weight applied to wage and pension terms.
 */
export function interpolateMediationLevers(
  unionLevers: NonWageBargainingLevers,
  employerLevers: NonWageBargainingLevers,
  unionWeight: number
): NormalizedBargainingLevers {
  const u = normalizeBargainingLevers(unionLevers);
  const e = normalizeBargainingLevers(employerLevers);
  const w = Math.max(0, Math.min(1, Number.isFinite(unionWeight) ? unionWeight : 0.5));

  const tierScore = Math.round(
    BENEFITS_TIER_INDEX[e.benefitsTier] +
      (BENEFITS_TIER_INDEX[u.benefitsTier] - BENEFITS_TIER_INDEX[e.benefitsTier]) * w
  );
  const benefitsTier = BENEFITS_TIERS[Math.max(0, Math.min(2, tierScore))] ?? DEFAULT_BENEFITS_TIER;

  const workweekHours = Math.max(
    WORKWEEK_HOURS_MIN,
    Math.min(
      WORKWEEK_HOURS_MAX,
      Math.round(e.workweekHours + (u.workweekHours - e.workweekHours) * w)
    )
  );
  const severanceWeeks = Math.max(
    SEVERANCE_WEEKS_MIN,
    Math.min(
      SEVERANCE_WEEKS_MAX,
      Math.round(e.severanceWeeks + (u.severanceWeeks - e.severanceWeeks) * w)
    )
  );

  return { benefitsTier, workweekHours, severanceWeeks };
}

export function benefitsTierLabel(tier: BenefitsTier | undefined): string {
  switch (tier ?? DEFAULT_BENEFITS_TIER) {
    case "basic":
      return "Basic healthcare & PTO";
    case "comprehensive":
      return "Comprehensive healthcare & PTO";
    default:
      return "Standard benefits";
  }
}
