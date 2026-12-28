import { openingProgramCategoryScales } from "@/lib/seeds/reference/rules/openingProgramCostScale";
import { PLAYER_RESET_DEFICIT_GDP_SHARE_1991 } from "@/lib/seeds/reference/rules/openingFiscalEnvelope";

/**
 * Countries whose 2027 law books are priced on older anchors and carry no fit of
 * their own. The US and Canada are fitted at seed, and Russia opens near balance.
 */
export const FITTED_2027_COUNTRIES = ["UK", "JP", "DE", "CN"] as const;

/** Names the seeded budgets use for a category the law book calls something else. */
const CATEGORY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  health: ["healthcare"],
  healthcare: ["health"],
  pensions: ["statePensions"],
  socialSecurity: ["welfare"],
  infrastructure: ["transport"],
  transport: ["infrastructure"],
};

/** Seeded spending restated in the categories the law book actually prices. */
export function openingTargetsForBook(
  seeded: Readonly<Record<string, number>>,
  programCostByCategory: Readonly<Record<string, number>>
): Record<string, number> {
  const targets: Record<string, number> = {};
  for (const [name, amount] of Object.entries(seeded)) {
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const priced = [name, ...(CATEGORY_ALIASES[name] ?? [])].find(
      (key) => (programCostByCategory[key] ?? 0) > 0
    );
    const key = priced ?? "other";
    targets[key] = (targets[key] ?? 0) + amount;
  }
  return targets;
}

/**
 * Factor to apply to each category's current program costs so the budget opens
 * just short of balance with its seeded mix. Null when the inputs are unusable.
 */
export function openingProgramFitFactors(input: {
  gdp: number;
  annualRevenue: number;
  annualDebtService: number;
  spendingTotal: number;
  programCostByCategory: Readonly<Record<string, number>>;
  seededByCategory: Readonly<Record<string, number>> | undefined;
}): Record<string, number> | null {
  const { gdp, annualRevenue, annualDebtService, spendingTotal, programCostByCategory } = input;
  if (![gdp, annualRevenue, annualDebtService, spendingTotal].every(Number.isFinite)) return null;
  const programCost = Object.values(programCostByCategory).reduce((sum, cost) => sum + cost, 0);
  if (gdp <= 0 || annualRevenue <= 0 || !(programCost > 0)) return null;
  const targets = openingTargetsForBook(input.seededByCategory ?? {}, programCostByCategory);
  if (Object.keys(targets).length === 0) return null;
  const factors = openingProgramCategoryScales({
    gdp,
    annualRevenue,
    annualDebtService,
    fixedOperatingCost: Math.max(0, spendingTotal - annualDebtService - programCost),
    programCostByCategory,
    targetByCategory: targets,
    maximumDeficitGdpShare: PLAYER_RESET_DEFICIT_GDP_SHARE_1991,
  });
  // A country that cannot cover coupons and grants would fit to free programs.
  return Object.values(factors).every((f) => Number.isFinite(f) && f > 0) ? factors : null;
}

/** Running founding scales after another fit is applied on top of them. */
export function composeProgramScales(
  previous: Readonly<Record<string, number>> | undefined,
  factors: Readonly<Record<string, number>>
): Record<string, number> {
  const scales: Record<string, number> = { ...previous };
  for (const [category, factor] of Object.entries(factors))
    scales[category] = (previous?.[category] ?? 1) * factor;
  return scales;
}
