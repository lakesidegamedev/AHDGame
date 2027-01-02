/**
 * What marketing, logistics and research budgets do to the strength they pay
 * for, from the same formulas the turn runs.
 *
 * Pure: company figures and a daily budget in, strength readings out.
 */
import {
  calcLogisticsGrowth,
  calcMarketingGrowth,
  calcRdGrowth,
  LOGISTICS_DECAY_RATE,
  RD_DECAY_RATE,
} from "@/lib/constants/corporations";
import {
  marketingStrengthEquilibrium,
  productDevelopmentDailyAnchor,
} from "@/lib/corporations/strengthProjection";

type DevelopmentProjects = Parameters<typeof productDevelopmentDailyAnchor>[1];

export interface BudgetStrengthCompany {
  marketingStrength?: number;
  marketingDecayRate?: number;
  logisticsStrength?: number;
  rdScore?: number;
  rdDevelopmentProjects?: DevelopmentProjects;
  researchClimateFactor?: number;
}

export interface BudgetStrength {
  now: number;
  /** Change per turn at this budget, fading included. */
  net: number;
  /** Where the strength comes to rest. Null when it has no fixed resting point. */
  settles: number | null;
}

export type StrengthBudget = "marketing" | "logistics" | "research";

/** Strength under one budget, given in game dollars a day. */
export function budgetStrength(
  company: BudgetStrengthCompany,
  budget: StrengthBudget,
  dailyAnchor: number
): BudgetStrength {
  if (budget === "marketing") {
    const now = company.marketingStrength ?? 0;
    const decay = company.marketingDecayRate ?? 0;
    return {
      now,
      net: calcMarketingGrowth(dailyAnchor, now) - now * decay,
      settles: marketingStrengthEquilibrium(dailyAnchor, decay),
    };
  }
  if (budget === "logistics") {
    const now = company.logisticsStrength ?? 0;
    const growth = calcLogisticsGrowth(dailyAnchor);
    return {
      now,
      net: growth - now * LOGISTICS_DECAY_RATE,
      settles: dailyAnchor > 0 ? growth / LOGISTICS_DECAY_RATE : 0,
    };
  }
  const now = company.rdScore ?? 0;
  // A product in development takes its share of the budget first; only the rest earns points.
  const development = productDevelopmentDailyAnchor(
    dailyAnchor,
    company.rdDevelopmentProjects ?? []
  );
  const research = Math.max(0, dailyAnchor - development) * (company.researchClimateFactor ?? 1);
  return { now, net: calcRdGrowth(research, now) - now * RD_DECAY_RATE, settles: null };
}

/** The same reading in one short sentence. */
export function budgetStrengthText({ now, net, settles }: BudgetStrength): string {
  const level = `Strength ${Math.round(now)}`;
  if (settles !== null && Math.round(settles) !== Math.round(now))
    return `${level}, ${settles > now ? "rising" : "fading"} towards ${Math.round(settles)}.`;
  if (Math.abs(net) < 0.005) return `${level}, holding steady.`;
  return `${level}, ${net > 0 ? "up" : "down"} ${Math.abs(net).toFixed(2)} a turn.`;
}
