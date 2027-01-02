import type { FormulaGrant } from "@/lib/db/types/budget";

export interface GrantRegion {
  id: string;
  population: number;
  povertyRate: number;
}

/** Macro poverty values are percentages; zero is a valid observation. */
export function grantPovertyRate(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 && value <= 100 ? value : 12;
}

export function formulaGrantPool(revenue: number, programs: readonly FormulaGrant[]): number {
  return programs.reduce((sum, p) => sum + (revenue * p.poolPercentage) / 100, 0);
}

/** Most of a category that grants may take; national programs keep the rest. */
export const MAX_GRANT_SHARE_OF_CATEGORY = 0.8;

/** Purely national functions that never finance intergovernmental formula grants. */
const PROTECTED_NATIONAL_GRANT_EXCLUSIONS: ReadonlySet<string> = new Set([
  "defense",
  "socialSecurity",
  "veterans",
  "foreignAffairs",
  "intelligence",
]);

function resolveGrantTargetCategory(
  programCategory: string,
  byCategory: Readonly<Record<string, number>>
): string {
  if (programCategory in byCategory) return programCategory;
  if ("other" in byCategory) return "other";
  return programCategory;
}

function spillUnplacedIntoCategories(
  net: Record<string, number>,
  byCategory: Readonly<Record<string, number>>,
  categories: readonly string[],
  unplaced: number
): number {
  if (!(unplaced > 0)) return 0;
  const rooms = categories.map((category) => ({
    category,
    room: Math.max(
      0,
      (net[category] ?? 0) -
        Math.max(0, byCategory[category] ?? 0) * (1 - MAX_GRANT_SHARE_OF_CATEGORY)
    ),
  }));
  const room = rooms.reduce((sum, r) => sum + r.room, 0);
  const placed = Math.min(unplaced, room);
  if (placed > 0 && room > 0) {
    for (const r of rooms) {
      if (r.room > 0) net[r.category] -= (placed * r.room) / room;
    }
  }
  return unplaced - placed;
}

/**
 * National program costs left once the grants inside each category are booked on
 * their own line. Each program draws from its own category up to the 80% cap;
 * any overflow spills only into other grant-bearing or non-mandate categories
 * so Defense, Social Security, and Veterans are never bled by grant caps.
 */
export function programCostsNetOfGrants(
  byCategory: Readonly<Record<string, number>>,
  grantPool: number,
  programs: readonly FormulaGrant[]
): Record<string, number> {
  const net: Record<string, number> = { ...byCategory };
  const totalShare = programs.reduce((sum, p) => sum + p.poolPercentage, 0);
  if (!(grantPool > 0) || !(totalShare > 0)) return net;
  const grantCategories = new Set<string>();
  let unplaced = 0;
  for (const program of programs) {
    const targetCategory = resolveGrantTargetCategory(program.budgetCategory, byCategory);
    grantCategories.add(targetCategory);
    const grant = (grantPool * program.poolPercentage) / totalShare;
    const before = Math.max(0, byCategory[targetCategory] ?? 0);
    const floor = before * (1 - MAX_GRANT_SHARE_OF_CATEGORY);
    const taken = Math.min(grant, Math.max(0, (net[targetCategory] ?? 0) - floor));
    if (taken > 0) net[targetCategory] -= taken;
    unplaced += grant - taken;
  }
  // Spill overflow across grant-bearing categories first, then non-mandate categories.
  unplaced = spillUnplacedIntoCategories(
    net,
    byCategory,
    Object.keys(net).filter((category) => grantCategories.has(category)),
    unplaced
  );
  if (unplaced > 0) {
    spillUnplacedIntoCategories(
      net,
      byCategory,
      Object.keys(net).filter(
        (category) =>
          !grantCategories.has(category) && !PROTECTED_NATIONAL_GRANT_EXCLUSIONS.has(category)
      ),
      unplaced
    );
  }
  return net;
}

/** Regional receipts retain the fiscal year's appropriation until annual repricing. */
export function annualFormulaGrantPool(
  booked: number | undefined,
  revenue: number,
  programs: readonly FormulaGrant[]
): number {
  return booked !== undefined && Number.isFinite(booked) && booked >= 0
    ? booked
    : formulaGrantPool(revenue, programs);
}

/** Same grant formulas for bootstrap, annual rollover and headless hosts. */
export function allocateFormulaGrants(
  revenue: number,
  programs: readonly FormulaGrant[],
  regions: readonly GrantRegion[]
): Record<string, number> {
  if (!Number.isFinite(revenue) || revenue < 0) throw new Error("Invalid grant revenue");
  if (
    regions.some(
      (r) =>
        !Number.isFinite(r.population) ||
        r.population < 0 ||
        !Number.isFinite(r.povertyRate) ||
        r.povertyRate < 0 ||
        r.povertyRate > 100
    )
  )
    throw new Error("Invalid grant region");
  const totalPopulation = regions.reduce((sum, r) => sum + r.population, 0);
  const totalPoverty = regions.reduce((sum, r) => sum + r.population * r.povertyRate, 0);
  const result = Object.fromEntries(regions.map((r) => [r.id, 0]));
  for (const program of programs) {
    const pool = (revenue * program.poolPercentage) / 100;
    for (const region of regions) {
      const population = totalPopulation > 0 ? region.population / totalPopulation : 0;
      const poverty =
        totalPoverty > 0 ? (region.population * region.povertyRate) / totalPoverty : population;
      const weights = program.hybridWeights ?? { population: 0.5, poverty: 0.5 };
      const share =
        program.formulaType === "poverty"
          ? poverty
          : program.formulaType === "hybrid"
            ? weights.population * population + weights.poverty * poverty
            : population;
      result[region.id] += pool * share;
    }
  }
  return result;
}

/** Current formula estimate, normalized to the actual booked regional receipt. */
export function formulaGrantBreakdown(
  booked: number,
  regionId: string,
  programs: readonly FormulaGrant[],
  regions: readonly GrantRegion[]
) {
  const weights = programs.map((program) => ({
    program: program.programName,
    weight: allocateFormulaGrants(1, [program], regions)[regionId] ?? 0,
  }));
  const total = weights.reduce((sum, p) => sum + p.weight, 0);
  if (!(total > 0)) return [{ program: "Unallocated grants", amount: booked }];
  return weights.map((p) => ({ program: p.program, amount: (booked * p.weight) / total }));
}

/** Preserve a balanced modeled region's service mix when its opening grant is reconciled. */
export function openingRegionalGrantBudget(input: {
  revenue: number;
  oldGrant: number;
  newGrant: number;
  spending: Readonly<Record<string, number>>;
}) {
  const revenue = input.revenue - input.oldGrant + input.newGrant;
  const oldSpending = Object.values(input.spending).reduce((sum, n) => sum + n, 0);
  if (!Number.isFinite(revenue) || revenue < 0 || oldSpending <= 0)
    throw new Error("Invalid opening regional grant budget");
  const byCategory = Object.fromEntries(
    Object.entries(input.spending).map(([key, value]) => [key, (value * revenue) / oldSpending])
  );
  const spending = Object.values(byCategory).reduce((sum, n) => sum + n, 0);
  return { revenue, byCategory, spending, surplus: revenue - spending };
}
