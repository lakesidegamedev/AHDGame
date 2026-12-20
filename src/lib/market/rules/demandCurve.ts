/**
 * Household demand curves (stage `producerDemandCurveStage`).
 *
 * A flat budget-at-one-ceiling order fills by units, so more supply never sells more
 * and every good takes a fixed income share. Two pure fixes:
 *
 * - Price: each order becomes a short ladder. The top step is the old order; each
 *   lower step adds the units a household buys at that lower price,
 *   `Q(p) = Q0 * (p / p0) ^ -elasticity`. A lower step only fills at a seller who
 *   asks that little, so it never shows as a shortage at a higher price.
 * - Income: basket weights shift with income against the world reference,
 *   `w * incomeIndex ^ (incomeElasticity - 1)`, renormalised so total spending is
 *   unchanged: richer households spend more on discretionary goods, less on essentials.
 *
 * Elasticities are long-run empirical estimates, low for essentials and above one for
 * discretionary goods.
 */
import type { CommodityType } from "@/lib/constants/commodities";

export interface DemandElasticity {
  /** How much quantity falls as price rises: Q ~ p^-price. */
  price: number;
  /** How a good's budget share moves with income: share ~ income^(income - 1). */
  income: number;
}

export const DEMAND_ELASTICITY: Partial<Record<CommodityType, DemandElasticity>> = {
  food: { price: 0.25, income: 0.5 },
  energy: { price: 0.3, income: 0.6 },
  natural_gas: { price: 0.3, income: 0.6 },
  pharmaceuticals: { price: 0.3, income: 0.9 },
  healthcare_services: { price: 0.35, income: 1.1 },
  real_estate_services: { price: 0.4, income: 0.9 },
  freight: { price: 0.5, income: 1.0 },
  chemicals: { price: 0.6, income: 1.0 },
  network_services: { price: 0.6, income: 1.1 },
  plastics: { price: 0.7, income: 1.0 },
  building_materials: { price: 0.8, income: 1.2 },
  financial_services: { price: 0.9, income: 1.4 },
  software: { price: 1.0, income: 1.3 },
  advertising: { price: 0.8, income: 1.2 },
  construction_services: { price: 0.8, income: 1.1 },
  consumer_goods: { price: 1.0, income: 1.3 },
  electronics: { price: 1.2, income: 1.4 },
  consulting_services: { price: 1.2, income: 1.5 },
  vehicles: { price: 1.3, income: 1.5 },
};

const NEUTRAL: DemandElasticity = { price: 0, income: 1 };

export function demandElasticity(commodity: string): DemandElasticity {
  return DEMAND_ELASTICITY[commodity as CommodityType] ?? NEUTRAL;
}

/** Price of each ladder step as a share of the top step's ceiling. */
export const DEMAND_CURVE_STEPS = [1, 0.85, 0.7, 0.55] as const;

/** Upward elastic price rungs above `top` when `ceilingUnitPrice > top`. */
export const UPWARD_DEMAND_CURVE_STEPS = [2.2, 1.6, 1.25] as const;

/** The income index is clamped so a degenerate reading cannot zero a good. */
export const INCOME_INDEX_MIN = 0.25;
export const INCOME_INDEX_MAX = 4;

export interface DemandStep {
  /** 0 is the top step, the order the market always placed. */
  step: number;
  maximumUnitPrice: number;
  units: number;
  maximumSpend: number;
}

function positive(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

/**
 * One good's ladder, inside one real budget.
 *
 * Quantities are incremental: step k carries only the units the household adds
 * between step k-1's price and its own. The cumulative quantity at step k's
 * price is `min(Q0 * share^-e, budget / price)`: elastic demand, never more
 * than the good's own budget buys at that price. Cheaper prices buy more
 * units with the same money; they never fund spending beyond it.
 */
export function demandSteps(input: {
  budget: number;
  maximumUnitPrice: number;
  /** Optional higher ceiling for step 0 without shrinking baseUnits or changing lower steps. */
  ceilingUnitPrice?: number;
  priceElasticity: number;
}): DemandStep[] {
  const budget = positive(input.budget);
  const top = positive(input.maximumUnitPrice);
  if (budget <= 0 || top <= 0) return [];
  const ceiling = Math.max(top, positive(input.ceilingUnitPrice ?? top));
  const baseUnits = budget / top;
  const elasticity = positive(input.priceElasticity);
  if (elasticity <= 0) {
    return [{ step: 0, maximumUnitPrice: ceiling, units: baseUnits, maximumSpend: budget }];
  }
  const steps: DemandStep[] = [];
  let previousUnits = 0;
  if (ceiling > top) {
    const upwardPrices: number[] = [ceiling];
    for (const mult of UPWARD_DEMAND_CURVE_STEPS) {
      const p = top * mult;
      if (p < ceiling && p > top) upwardPrices.push(p);
    }
    upwardPrices.push(top);
    for (const price of upwardPrices) {
      const ratio = price / top;
      const cumulative = Math.min(baseUnits * Math.pow(ratio, -elasticity), budget / price);
      const units = cumulative - previousUnits;
      if (!(units > 0)) continue;
      previousUnits = cumulative;
      steps.push({
        step: steps.length,
        maximumUnitPrice: price,
        units,
        maximumSpend: steps.length === 0 ? budget : units * price,
      });
    }
  } else {
    previousUnits = baseUnits;
    steps.push({ step: 0, maximumUnitPrice: top, units: baseUnits, maximumSpend: budget });
  }
  for (let k = 1; k < DEMAND_CURVE_STEPS.length; k++) {
    const share = DEMAND_CURVE_STEPS[k]!;
    const price = top * share;
    const cumulative = Math.min(baseUnits * Math.pow(share, -elasticity), budget / price);
    const units = cumulative - previousUnits;
    if (!(units > 0)) continue;
    previousUnits = cumulative;
    steps.push({ step: steps.length, maximumUnitPrice: price, units, maximumSpend: units * price });
  }
  return steps;
}

/**
 * Most a ladder can spend if every step fills at one market price `price`:
 * the cumulative quantity up to that price times the price. Exported so tests
 * and previews can check the single-budget rule.
 */
export function ladderSpendAt(steps: readonly DemandStep[], price: number): number {
  const units = steps.filter((s) => s.maximumUnitPrice >= price).reduce((n, s) => n + s.units, 0);
  return units * price;
}

/** Prime rate (percent) at which households spend the base share of their cash. */
export const NEUTRAL_PRIME_RATE_PCT = 5;
/** Change in the spent share per percentage point of prime rate above neutral. */
export const SPEND_RATE_SENSITIVITY = 0.01;
export const SPEND_FRACTION_MIN = 0.75;
export const SPEND_FRACTION_MAX = 0.97;

/**
 * Share of its cash a household spends this turn, given the country's prime
 * rate: dearer money means more saving, cheaper money more spending. A missing
 * rate keeps the base share.
 */
export function householdSpendFraction(base: number, primeRatePct: number | undefined): number {
  if (typeof primeRatePct !== "number" || !Number.isFinite(primeRatePct)) return base;
  const shifted = base - SPEND_RATE_SENSITIVITY * (primeRatePct - NEUTRAL_PRIME_RATE_PCT);
  // Bound around the base, so a base outside the band is never moved by the
  // bounds themselves: at the neutral rate the base comes back unchanged.
  const lo = Math.min(base, SPEND_FRACTION_MIN);
  const hi = Math.max(base, SPEND_FRACTION_MAX);
  return Math.min(hi, Math.max(lo, shifted));
}

/**
 * Each state's household income against the median across the states given:
 * 1 is a median-income state, 2 earns twice the median. Incomes must share one
 * currency. States with no usable income are left out (they read as 1).
 */
export function incomeIndexByState(
  rows: readonly { stateId: string; income: number }[]
): Map<string, number> {
  const usable = rows.filter((r) => Number.isFinite(r.income) && r.income > 0);
  const out = new Map<string, number>();
  if (usable.length === 0) return out;
  const sorted = usable.map((r) => r.income).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  if (!(median > 0)) return out;
  for (const r of usable) out.set(r.stateId, r.income / median);
  return out;
}

/**
 * Basket weights for a household at `incomeIndex` (its income over the world
 * reference). Renormalised to the same total, so only the mix moves.
 */
export function incomeAdjustedWeights<T extends { commodity: string; weight: number }>(
  products: readonly T[],
  incomeIndex: number
): T[] {
  const index = Number.isFinite(incomeIndex)
    ? Math.min(INCOME_INDEX_MAX, Math.max(INCOME_INDEX_MIN, incomeIndex))
    : 1;
  if (index === 1) return products.map((p) => ({ ...p }));
  const total = products.reduce((n, p) => n + positive(p.weight), 0);
  if (!(total > 0)) return products.map((p) => ({ ...p }));
  const shifted = products.map((p) => ({
    product: p,
    weight: positive(p.weight) * Math.pow(index, demandElasticity(p.commodity).income - 1),
  }));
  const shiftedTotal = shifted.reduce((n, p) => n + p.weight, 0);
  if (!(shiftedTotal > 0)) return products.map((p) => ({ ...p }));
  return shifted.map(({ product, weight }) => ({
    ...product,
    weight: (weight * total) / shiftedTotal,
  }));
}
