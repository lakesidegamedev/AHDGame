/**
 * NPP CEO careers, merit-gated leveling, scouting tiers, and convex superstar
 * pay demands.
 *
 * Pure rules: track records, personality numbers, alignment, governance, and
 * economy inputs in; levels, scouting profiles, and pay numbers out. No
 * database, no clock, no randomness.
 */
import {
  COMPENSATION_TIER_PAY_MULT,
  ceoAlignmentEffects,
  governanceHireTerms,
  type CeoCompensationTier,
  type GovernanceGrade,
} from "./subsidiaryGovernance";

/** Highest CEO level a track record can reach. */
export const CEO_MAX_LEVEL = 10;

/** Turns between one pay review and the next. */
export const CEO_PAY_REVIEW_TURNS = 24;

/** Maximum profit share ceiling for a generational L10 CEO contract. */
export const CEO_PROFIT_SHARE_CAP = 0.25;

/** Minimum lane turns before an executive's detailed track record is scouted. */
export const CEO_SCOUTING_REVEAL_TURNS = 48;

/** Extra overhead discount earned per CEO level above the first. */
export const CEO_OVERHEAD_DISCOUNT_PER_LEVEL = 0.1;

/** Hard ceiling, in margin points, on the CEO overhead discount. */
export const CEO_OVERHEAD_DISCOUNT_CAP_PP = 2;

/**
 * Convex base-salary multipliers by level (index 0 = L1, index 9 = L10).
 * L10 costs nearly 2x L9 and over 8x L5 so elite executives only pay for
 * themselves on flagship operations.
 */
export const CEO_BASE_SALARY_MULTIPLIERS: readonly number[] = [
  0.4, 0.55, 0.75, 1.0, 1.35, 1.85, 2.5, 3.8, 6.0, 11.0,
] as const;

/** Base profit-share demand rate by level before size, growth, and temperament. */
export const CEO_PROFIT_SHARE_RATES: readonly number[] = [
  0.008, 0.011, 0.014, 0.018, 0.022, 0.03, 0.042, 0.06, 0.095, 0.15,
] as const;

/** Level-specific ceiling on the profit share a CEO may demand. */
export const CEO_PROFIT_SHARE_CAPS: readonly number[] = [
  0.06, 0.06, 0.07, 0.07, 0.08, 0.09, 0.11, 0.14, 0.18, 0.25,
] as const;

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function ceoProfitShareCap(level: number): number {
  const idx = clamp(Math.round(finiteOr(level, 1)), 1, CEO_MAX_LEVEL) - 1;
  return CEO_PROFIT_SHARE_CAPS[idx] ?? CEO_PROFIT_SHARE_CAP;
}

export interface CeoLevelRecord {
  turns: number;
  relMarginPp: number;
  kpisMet?: number;
  kpisMissed?: number;
}

/**
 * Pure merit CEO level (1 to 10) from a sector lane track record.
 *
 * Tenure alone caps out in the mid-tiers (L5-L6). Reaching L8, L9, and L10
 * requires sustained zero-sum outperformance against country-lane peers and a
 * proven mandate KPI record:
 * - L8: >= 144 turns and >= +4pp vs peers
 * - L9: >= 360 turns, >= +8pp vs peers, and >= 2 KPIs met
 * - L10: >= 600 turns, >= +12pp vs peers, >= 4 KPIs met, and > 2:1 KPI ratio
 */
export function ceoLevel(record: CeoLevelRecord | undefined): number {
  if (!record) return 1;
  const turns = finiteOr(record.turns, 0);
  if (turns <= 0) return 1;
  const relMarginPp = finiteOr(record.relMarginPp, 0);
  const kpisMet = Math.max(0, finiteOr(record.kpisMet ?? 0, 0));
  const kpisMissed = Math.max(0, finiteOr(record.kpisMissed ?? 0, 0));

  const experience = Math.min(turns, 720) / 160; // 0 .. 4.5
  const performance = clamp(relMarginPp, -10, 14) / 4; // -2.5 .. +3.5
  const kpiScore = clamp(kpisMet * 0.5 - kpisMissed * 0.75, -1.5, 2.0);
  let raw = clamp(Math.round(1 + experience + performance + kpiScore), 1, CEO_MAX_LEVEL);

  // Enforce strict merit thresholds on top executive tiers.
  const qualifiesL10 =
    turns >= 600 && relMarginPp >= 12 && kpisMet >= 4 && kpisMet > kpisMissed * 2;
  const qualifiesL9 = turns >= 360 && relMarginPp >= 8 && kpisMet >= 2;
  const qualifiesL8 = turns >= 144 && relMarginPp >= 4;

  if (raw >= 10 && !qualifiesL10) raw = 9;
  if (raw >= 9 && !qualifiesL9) raw = 8;
  if (raw >= 8 && !qualifiesL8) raw = 7;

  return clamp(raw, 1, CEO_MAX_LEVEL);
}

export interface CeoNextLevelGate {
  nextLevel: number;
  minTurns: number | null;
  minRelMarginPp: number | null;
  minKpisMet: number | null;
  requiresPositiveKpiRatio: boolean;
}

/**
 * Pure merit gate requirements for the next executive level, or null at L10.
 * L1 through L7 advance by combined tenure, peer margin, and KPI score; L8, L9,
 * and L10 additionally enforce strict zero-sum merit thresholds.
 */
export function ceoNextLevelGate(level: number): CeoNextLevelGate | null {
  const safe = clamp(Math.round(finiteOr(level, 1)), 1, CEO_MAX_LEVEL);
  if (safe >= CEO_MAX_LEVEL) return null;
  const nextLevel = safe + 1;
  if (nextLevel === 8) {
    return {
      nextLevel: 8,
      minTurns: 144,
      minRelMarginPp: 4,
      minKpisMet: null,
      requiresPositiveKpiRatio: false,
    };
  }
  if (nextLevel === 9) {
    return {
      nextLevel: 9,
      minTurns: 360,
      minRelMarginPp: 8,
      minKpisMet: 2,
      requiresPositiveKpiRatio: false,
    };
  }
  if (nextLevel === 10) {
    return {
      nextLevel: 10,
      minTurns: 600,
      minRelMarginPp: 12,
      minKpisMet: 4,
      requiresPositiveKpiRatio: true,
    };
  }
  return {
    nextLevel,
    minTurns: null,
    minRelMarginPp: null,
    minKpisMet: null,
    requiresPositiveKpiRatio: false,
  };
}

export type CeoScoutingTier =
  "unproven" | "promising" | "solid" | "standout" | "elite" | "luminary";

export interface CeoScoutingProfile {
  /** False until the executive logs at least CEO_SCOUTING_REVEAL_TURNS in the lane. */
  scouted: boolean;
  tier: CeoScoutingTier;
  turnsLogged: number;
  turnsRemainingToReveal: number;
}

/**
 * Scouting summary for hiring pickers. Untested NPPs (<48 turns in lane) show
 * a rough readiness read without leaking future performance; once scouted,
 * their full peer-beating track record and KPI history unlock.
 */
export function ceoScoutingProfile(
  record: CeoLevelRecord | undefined,
  personality?: { ambition?: number; loyalty?: number; stubbornness?: number }
): CeoScoutingProfile {
  const turns = Math.max(0, finiteOr(record?.turns ?? 0, 0));
  if (turns < CEO_SCOUTING_REVEAL_TURNS) {
    const ambition = finiteOr(personality?.ambition ?? 50, 50);
    const loyalty = finiteOr(personality?.loyalty ?? 50, 50);
    const promising = ambition >= 65 || (ambition >= 55 && loyalty >= 60);
    return {
      scouted: false,
      tier: promising ? "promising" : "unproven",
      turnsLogged: turns,
      turnsRemainingToReveal: Math.max(0, CEO_SCOUTING_REVEAL_TURNS - turns),
    };
  }
  const lv = ceoLevel(record);
  const rel = finiteOr(record?.relMarginPp ?? 0, 0);
  const tier: CeoScoutingTier =
    lv >= 9
      ? "luminary"
      : lv >= 7 || rel >= 6
        ? "elite"
        : lv >= 5 || rel >= 2
          ? "standout"
          : "solid";
  return {
    scouted: true,
    tier,
    turnsLogged: turns,
    turnsRemainingToReveal: 0,
  };
}

/**
 * Margin points removed from a corporation's management overhead by its CEO.
 * The discount grows with level, is capped in margin points, and can never
 * remove more overhead than the corporation actually pays.
 */
export function ceoOverheadDiscountPp(level: number, overheadPp: number): number {
  if (!Number.isFinite(overheadPp) || overheadPp <= 0) return 0;
  const safeLevel = clamp(level, 1, CEO_MAX_LEVEL);
  const fraction = Math.min(1, (safeLevel - 1) * CEO_OVERHEAD_DISCOUNT_PER_LEVEL);
  const discount = overheadPp * fraction;
  return Math.min(discount, CEO_OVERHEAD_DISCOUNT_CAP_PP, overheadPp);
}

/**
 * Base daily salary for a CEO level on the convex superstar curve.
 * Optional compensation tier scales target pay (0.85x / 1.00x / 1.25x).
 */
export function ceoBaseSalary(
  level: number,
  eraSalaryUnit: number,
  compensationTier: CeoCompensationTier = "market"
): number {
  if (!Number.isFinite(eraSalaryUnit) || eraSalaryUnit <= 0) return 0;
  const idx = clamp(Math.round(finiteOr(level, 1)), 1, CEO_MAX_LEVEL) - 1;
  const mult = CEO_BASE_SALARY_MULTIPLIERS[idx] ?? 0.4;
  const tierMult = COMPENSATION_TIER_PAY_MULT[compensationTier] ?? 1.0;
  return eraSalaryUnit * mult * tierMult;
}

/** Inputs for one CEO pay review. */
export interface PayDemandInput {
  /** CEO level, 1 to 10. */
  level: number;
  /** Profit over the trailing window. A loss or zero means no profit share. */
  trailingProfit: number;
  /** Plants the corporation runs, used as a size proxy. */
  plantCount: number;
  /** Trailing profit growth as a fraction, so 0.1 means ten percent. */
  growthRate: number;
  /** CEO ambition, 0 to 100. */
  ambition: number;
  /** CEO loyalty, 0 to 100. */
  loyalty: number;
  /** Salary unit for the era. */
  eraSalaryUnit: number;
  /** Salary the CEO is paid today. */
  currentSalary: number;
  /** Optional dynamic alignment (0 to 100); high alignment softens demands, friction raises them. */
  alignment?: number;
  /** Optional board governance grade (A-F); weak boards pay a risk premium for L8+ talent. */
  governanceRating?: GovernanceGrade | string | null;
  /** Optional executive compensation tier. */
  compensationTier?: CeoCompensationTier;
  /** True after a missed Mandate KPI: strips raise leverage so demand cannot exceed current pay. */
  payDemandFrozen?: boolean;
}

/**
 * The salary a CEO demands at a pay review on the convex superstar curve.
 * High alignment softens demands; weak governance adds an L8+ risk premium;
 * a missed mandate KPI freezes the demand at or below current salary.
 */
export function ceoPayDemand(input: PayDemandInput): number {
  const level = clamp(Math.round(finiteOr(input.level, 1)), 1, CEO_MAX_LEVEL);
  const idx = level - 1;
  const trailingProfit = finiteOr(input.trailingProfit, 0);
  const currentSalary = Math.max(0, finiteOr(input.currentSalary, 0));
  const tier = input.compensationTier ?? "market";
  const base = ceoBaseSalary(level, input.eraSalaryUnit, tier);
  const levelCap = ceoProfitShareCap(level);
  const alignMult =
    input.alignment != null ? ceoAlignmentEffects(input.alignment, tier).payDemandMult : 1.0;
  const govMult =
    input.governanceRating != null
      ? governanceHireTerms(input.governanceRating, level).riskPremiumMult
      : 1.0;
  const combinedMult = alignMult * govMult;

  const ceiling = base * combinedMult + levelCap * Math.max(0, trailingProfit);
  let computed: number;

  if (trailingProfit <= 0) {
    computed = Math.min(
      Math.round(Math.max(currentSalary, base * combinedMult)),
      Math.floor(ceiling)
    );
  } else {
    const plantCount = Math.max(1, finiteOr(input.plantCount, 1));
    const sizeFactor = clamp(Math.log2(plantCount / 300 + 1), 0.25, 2);
    const growthFactor = clamp(1 + finiteOr(input.growthRate, 0), 0.75, 1.5);
    const ambition = finiteOr(input.ambition, 50);
    const loyalty = finiteOr(input.loyalty, 50);
    const temperament = clamp(1 + (ambition - 50) / 100 - (loyalty - 50) / 200, 0.5, 1.5);
    const baseRate = CEO_PROFIT_SHARE_RATES[idx] ?? 0.008;
    const share = Math.min(
      levelCap,
      baseRate * sizeFactor * growthFactor * temperament * combinedMult
    );
    const raw = Math.max(currentSalary, base * combinedMult + share * trailingProfit);
    const clamped = Math.min(raw, ceiling);
    computed = Math.min(Math.round(clamped), Math.floor(ceiling));
  }

  if (input.payDemandFrozen) {
    return Math.max(0, Math.min(Math.round(currentSalary), computed));
  }
  return Math.max(0, computed);
}

/**
 * Whether a CEO accepts a counter offer. The threshold is a fraction of the
 * demand that rises with stubbornness, so a stubborn CEO holds out for more.
 */
export function counterAccepted(demand: number, counter: number, stubbornness: number): boolean {
  if (!Number.isFinite(demand) || !Number.isFinite(counter)) return false;
  const factor = clamp(0.75 + finiteOr(stubbornness, 0) / 400, 0.75, 1);
  const threshold = demand * factor;
  return counter >= threshold;
}

/** What the corporation does with a pay demand when nobody intervenes. */
export type DefaultPayAction = "accept" | "replace";

/**
 * The standing decision on a pay demand. A demand that costs no more than the
 * configured fraction of trailing profit is accepted automatically, as is a
 * demand of zero. Anything else replaces the CEO.
 */
export function defaultPayAction(
  demand: number,
  trailingProfit: number,
  autoAcceptProfitShare: number
): DefaultPayAction {
  if (!Number.isFinite(demand)) return "replace";
  if (demand <= 0) return "accept";
  const profit = finiteOr(trailingProfit, 0);
  if (profit <= 0) return "replace";
  const share = Math.max(0, finiteOr(autoAcceptProfitShare, 0));
  return demand <= share * profit ? "accept" : "replace";
}

/**
 * The next pay review turn. Reviews fall every twenty four turns from the
 * appointment turn.
 */
export function nextPayReviewTurn(
  appointedTurn: number,
  currentTurn: number,
  earliestTurn: number
): number {
  const appointed = finiteOr(appointedTurn, 0);
  const current = finiteOr(currentTurn, 0);
  const earliest = finiteOr(earliestTurn, 0);
  const start = appointed + CEO_PAY_REVIEW_TURNS;
  let reviewsAhead = Math.floor((current - start) / CEO_PAY_REVIEW_TURNS) + 1;
  reviewsAhead = Math.max(reviewsAhead, Math.ceil((earliest - start) / CEO_PAY_REVIEW_TURNS));
  reviewsAhead = Math.max(0, reviewsAhead);
  return start + CEO_PAY_REVIEW_TURNS * reviewsAhead;
}

/** Turns a pay demand stays open before the standing policy decides it. */
export const CEO_PAY_DEMAND_OPEN_TURNS = 12;

/**
 * A CEO salary unit is this share of the company's trailing daily revenue, so
 * base pay scales with the size of the business in its own currency.
 */
export const CEO_SALARY_UNIT_REVENUE_SHARE = 0.0012;

/** Standing policy when the owner sets none: accept a raise up to 8% of profit. */
export const DEFAULT_CEO_PAY_AUTO_ACCEPT_SHARE = 0.08;

/** Salary unit for a company from its trailing daily revenue. */
export function ceoSalaryUnit(trailingDailyRevenue: number): number {
  return Number.isFinite(trailingDailyRevenue) && trailingDailyRevenue > 0
    ? trailingDailyRevenue * CEO_SALARY_UNIT_REVENUE_SHARE
    : 0;
}

/** Owner responses to an open pay demand. */
export type CeoPayResponse =
  { action: "accept" } | { action: "counter"; amount: number } | { action: "replace" };

/** Outcome of a response: the salary to set, or a replacement. */
export type CeoPayOutcome =
  | { kind: "salary"; salary: number; accepted: "demand" | "counter" }
  | { kind: "replace"; reason: "owner" | "refusedCounter" };

/**
 * Resolve an owner response to an open demand. A refused counter means the
 * CEO walks out and the company appoints a new one.
 */
export function resolveCeoPayResponse(
  demand: number,
  response: CeoPayResponse,
  stubbornness: number
): CeoPayOutcome {
  if (response.action === "accept") {
    return { kind: "salary", salary: Math.max(0, Math.round(demand)), accepted: "demand" };
  }
  if (response.action === "replace") return { kind: "replace", reason: "owner" };
  const counter = Math.max(0, Math.round(finiteOr(response.amount, 0)));
  return counterAccepted(demand, counter, stubbornness)
    ? { kind: "salary", salary: counter, accepted: "counter" }
    : { kind: "replace", reason: "refusedCounter" };
}
