import { PURE_SPECIALIST_COST_DISCOUNT } from "@/lib/stores/rules/stock/conglomerateScope";

/** Offline comparison only. Monetary inputs are per turn in the same currency. */
export interface CompetitionGroup {
  id: string;
  eligible: boolean;
  priorRevenue: number;
  typicalPayroll: number;
  revenue: number;
  earnings: number;
  cash: number;
  paidWages: number;
  outsideSales: number;
  outsidePurchases: number;
  specialistCosts: number;
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const cents = (amount: number) => Math.floor(Math.max(0, amount) * 100);
const bases = ["sales", "payroll", "salesWithFocus"] as const;
type Basis = (typeof bases)[number] | "focus";
const sharesPerPool = 10;

const largeGroupStart = 0.005;
export function competitionWeights(share: number, fullWeightAt = 0.05) {
  if (!(fullWeightAt > largeGroupStart && fullWeightAt <= 1))
    throw new Error("Invalid upper share for the competition trial");
  if (!Number.isFinite(share) || share < 0 || share > 1)
    throw new Error("Invalid world revenue share");
  return {
    large: clamp((share - largeGroupStart) / (fullWeightAt - largeGroupStart)),
    challenger: clamp(Math.log(0.005 / Math.max(share, 0.0001)) / Math.log(50)),
  };
}

/** Trial input for the existing seller preference curve. Preserve any brand and quality factors. */
export function competitionPreferences(
  groupIds: ReadonlyMap<string, string>,
  priorGroupShares: ReadonlyMap<string, number>,
  existing: Readonly<Record<string, number>>,
  strength: number,
  policy: "raiseSmall" | "reduceLarge",
  fullWeightAt = 0.05
): Record<string, number> {
  if (!Number.isFinite(strength) || strength < 0 || strength > 1)
    throw new Error("Invalid preference strength");
  const factors = new Map(Object.entries(existing));
  if (strength === 0) return Object.fromEntries(factors);
  for (const [id, group] of groupIds) {
    const share = priorGroupShares.get(group);
    if (share === undefined || share === 0) continue;
    const { challenger, large } = competitionWeights(share, fullWeightAt);
    const adjustment =
      policy === "raiseSmall" ? 1 + strength * challenger : 1 / (1 + strength * large);
    if (adjustment !== 1) factors.set(id, (factors.get(id) ?? 1) * adjustment);
  }
  return Object.fromEntries(factors);
}

/** Standalone running-cost experiment. Never add these savings to a credit payment. */
export function specialistEfficiency(
  group: CompetitionGroup & { finalSales: number },
  share: number
) {
  const netSales = Math.max(group.finalSales, group.outsideSales - group.outsidePurchases);
  const saving =
    group.eligible && share > 0
      ? Math.min(
          PURE_SPECIALIST_COST_DISCOUNT * group.specialistCosts,
          0.02 * Math.min(netSales, group.revenue)
        )
      : 0;
  return {
    id: group.id,
    fullCents: cents(saving),
    taperedCents: cents(saving * competitionWeights(share).challenger),
  };
}

function limits(group: CompetitionGroup, worldRevenue: number, deductInputs: boolean) {
  const share = worldRevenue > 0 ? group.priorRevenue / worldRevenue : 0;
  const weights = competitionWeights(share);
  const active = group.eligible && share > 0 && group.revenue > 0;
  const excess = Math.max(0, group.earnings - 0.1 * group.revenue);
  const liquid = Math.max(0, group.cash - 2 * group.paidWages);
  const contribution = active ? Math.min(liquid, 0.001 * excess * weights.large) : 0;
  const marginWeight = group.revenue > 0 ? clamp((0.5 - group.earnings / group.revenue) / 0.4) : 0;
  const weight = active ? weights.challenger * marginWeight : 0;
  const outside = Math.max(0, group.outsideSales - (deductInputs ? group.outsidePurchases : 0));
  const backed = Math.min(outside, group.revenue);
  const payroll = Math.min(group.paidWages, 1.25 * group.typicalPayroll, 0.3 * backed);
  const salesLimit = 0.02 * backed;
  const focus = Math.min(salesLimit, PURE_SPECIALIST_COST_DISCOUNT * group.specialistCosts);
  return {
    id: group.id,
    share,
    contribution: cents(contribution),
    sales: cents(weight * salesLimit),
    payroll: cents(weight * 0.06 * payroll),
    focus: cents(weight * focus),
    salesWithFocus: cents(weight * (salesLimit + focus)),
  };
}

type Limits = ReturnType<typeof limits>;

// After the largest n claims hit the 10% cap, the rest must fund the other 10-n shares.
function affordablePool(rows: Limits[], basis: Basis, available: number) {
  const claims = rows
    .map((r) => r[basis])
    .filter((n) => n > 0)
    .sort((a, b) => b - a);
  if (claims.length < sharesPerPool) return 0;
  let remaining = claims.reduce((sum, n) => sum + n, 0);
  let cap = Math.floor(available / sharesPerPool);
  for (let n = 0; n < sharesPerPool; n++) {
    cap = Math.min(cap, Math.floor(remaining / (sharesPerPool - n)));
    remaining -= claims[n];
  }
  return cap * sharesPerPool;
}

// Split whole cents. Resolve equal remainders by stable group order.
function distribute(pool: number, weights: number[]) {
  const total = weights.reduce((sum, n) => sum + n, 0);
  if (!Number.isSafeInteger(total) || total < pool) throw new Error("Invalid trial capacity");
  if (!pool) return weights.map(() => 0);
  const parts = weights.map((weight, i) => {
    const exact = (weight / total) * pool;
    return { i, amount: Math.floor(exact), fraction: exact - Math.floor(exact) };
  });
  const result = parts.map((p) => p.amount);
  const left = pool - result.reduce((sum, n) => sum + n, 0);
  parts.sort((a, b) => b.fraction - a.fraction || a.i - b.i);
  for (let i = 0; i < left; i++) result[parts[i].i]++;
  return result;
}

/** One contribution per control group. Each alternative independently spends exactly that pool. */
export function compareCompetitionCredits(
  groups: readonly CompetitionGroup[],
  deductInputs = true
) {
  const ids = new Set<string>();
  for (const g of groups) {
    if (!g.id || ids.has(g.id)) throw new Error("Expected one entry per control group");
    ids.add(g.id);
    for (const n of [
      g.priorRevenue,
      g.typicalPayroll,
      g.revenue,
      g.paidWages,
      g.outsideSales,
      g.outsidePurchases,
      g.specialistCosts,
    ]) {
      if (!Number.isFinite(n) || n < 0) throw new Error("Invalid trial input");
    }
    if (!Number.isFinite(g.cash) || !Number.isFinite(g.earnings))
      throw new Error("Invalid trial finances");
  }
  const sorted = [...groups].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const world = sorted.reduce((sum, g) => sum + g.priorRevenue, 0);
  const rows = sorted.map((g) => limits(g, world, deductInputs));
  const available = rows.reduce((sum, r) => sum + r.contribution, 0);
  const poolCents = Math.min(...bases.map((b) => affordablePool(rows, b, available)));
  const contributions = distribute(
    poolCents,
    rows.map((r) => r.contribution)
  );
  const credits = (basis: Basis) =>
    distribute(
      poolCents,
      rows.map((r) => Math.min(r[basis], poolCents / sharesPerPool))
    );
  const sales = credits("sales");
  const payroll = credits("payroll");
  const salesWithFocus = credits("salesWithFocus");
  return {
    availableCents: available,
    focusOnlyCapacityCents: affordablePool(rows, "focus", available),
    poolCents,
    groups: rows.map((r, i) => ({
      id: r.id,
      share: r.share,
      contributionCents: contributions[i],
      salesCents: sales[i],
      payrollCents: payroll[i],
      salesWithFocusCents: salesWithFocus[i],
    })),
  };
}

/**
 * Compare one closed window, with amounts expressed per turn. Keep a single
 * consolidated ownership map and reporting currency throughout. Protect
 * verified final demand, net business swaps across turns and use closing
 * liquidity only. This experiment makes no payments.
 */
export function compareCreditWindow(
  frames: readonly {
    turn: number;
    groups: readonly (CompetitionGroup & { finalSales: number })[];
  }[]
) {
  if (!frames.length) throw new Error("Missing credit history");
  const sums = new Map<string, CompetitionGroup & { finalSales: number }>();
  for (const [index, frame] of frames.entries()) {
    if (
      !Number.isSafeInteger(frame.turn) ||
      frame.turn !== frames[0].turn + index ||
      new Set(frame.groups.map((g) => g.id)).size !== frame.groups.length ||
      frame.groups.length !== frames[0].groups.length
    )
      throw new Error("Incomplete credit history");
    for (const g of frame.groups) {
      const previous = sums.get(g.id);
      if (
        !g.id ||
        !Number.isFinite(g.cash) ||
        !Number.isFinite(g.earnings) ||
        g.finalSales > g.outsideSales ||
        (index > 0 && (!previous || previous.priorRevenue !== g.priorRevenue))
      )
        throw new Error("Invalid credit history");
      const next = {
        ...g,
        eligible: g.eligible && (previous?.eligible ?? true),
        earnings: (previous?.earnings ?? 0) + g.earnings,
      };
      for (const key of [
        "finalSales",
        "outsideSales",
        "outsidePurchases",
        "revenue",
        "typicalPayroll",
        "paidWages",
        "specialistCosts",
      ] as const) {
        if (!Number.isFinite(g[key]) || g[key] < 0) throw new Error("Invalid credit row");
        next[key] += previous?.[key] ?? 0;
      }
      sums.set(g.id, next);
    }
  }
  const count = frames.length;
  const averages = Array.from(sums.values(), (g) => ({
    ...g,
    earnings: g.earnings / count,
    revenue: g.revenue / count,
    paidWages: g.paidWages / count,
    typicalPayroll: g.typicalPayroll / count,
    specialistCosts: g.specialistCosts / count,
    outsideSales: Math.max(g.finalSales, g.outsideSales - g.outsidePurchases) / count,
    outsidePurchases: 0,
  }));
  return { averages, comparison: compareCompetitionCredits(averages) };
}
