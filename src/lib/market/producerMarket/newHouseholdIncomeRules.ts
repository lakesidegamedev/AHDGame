/**
 * New household income: new money paid to households each turn so a closed
 * economy can grow. Each country's households get a share of their own income
 * this turn (wages plus budget transfers), scaling with real GDP growth, gently
 * supported below the country's inflation target while growing, nothing while
 * the economy shrinks, and tapered off when inflation runs hot. Every wallet in
 * a country gets the same share of its income, so the money favours no company,
 * sector, good or player: households spend it by the same rules as the rest of
 * their money. Pure.
 */

/** Share of household income paid per percentage point of annual real GDP growth... */
export const NEW_HOUSEHOLD_INCOME_PER_GROWTH_POINT = 0.02;
/** ...never more than this share of household income in a turn. */
export const NEW_HOUSEHOLD_INCOME_MAX_SHARE = 0.055;

const DEFAULT_INFLATION_TARGET_PCT = 2.0;
const REFLATION_MAX_BOOST = 0.015;
const REFLATION_GAP_FULL_PP = 3.0;
const REFLATION_GROWTH_RAMP_PCT = 1.0;
const OVERHEAT_TAPER_START_PP = 2.0;
const OVERHEAT_TAPER_WIDTH_PP = 6.0;

/** gameConfig.newHouseholdIncomeStage >= 1 (absent = 1, on). */
export function newHouseholdIncomeOn(env: { newHouseholdIncomeStage?: number }): boolean {
  return (env.newHouseholdIncomeStage ?? 1) >= 1;
}

interface NewHouseholdIncomeInflationContext {
  inflationRatePct?: number | null;
  targetInflationPct?: number | null;
}

/** Share of household income paid as new income, from annual real GDP growth and inflation context. */
export function newHouseholdIncomeShare(
  realGdpGrowthPct: number | null | undefined,
  inflation?: NewHouseholdIncomeInflationContext
): number {
  if (
    typeof realGdpGrowthPct !== "number" ||
    !Number.isFinite(realGdpGrowthPct) ||
    realGdpGrowthPct <= 0
  ) {
    return 0;
  }
  const growthShare = realGdpGrowthPct * NEW_HOUSEHOLD_INCOME_PER_GROWTH_POINT;
  const infl = inflation?.inflationRatePct;
  if (typeof infl !== "number" || !Number.isFinite(infl)) {
    return Math.min(NEW_HOUSEHOLD_INCOME_MAX_SHARE, growthShare);
  }
  const target =
    typeof inflation?.targetInflationPct === "number" &&
    Number.isFinite(inflation.targetInflationPct)
      ? inflation.targetInflationPct
      : DEFAULT_INFLATION_TARGET_PCT;
  // Scale sub-target reflation smoothly across 0%..1% GDP growth so shrinking economies stay at 0% without a cliff.
  const growthActiveScale = Math.min(1, realGdpGrowthPct / REFLATION_GROWTH_RAMP_PCT);
  const reflationBoost =
    infl < target
      ? Math.min(1, (target - infl) / REFLATION_GAP_FULL_PP) *
        REFLATION_MAX_BOOST *
        growthActiveScale
      : 0;
  const overheatExcess = Math.max(0, infl - (target + OVERHEAT_TAPER_START_PP));
  const overheatScale = Math.max(0, 1 - overheatExcess / OVERHEAT_TAPER_WIDTH_PP);
  return Math.min(NEW_HOUSEHOLD_INCOME_MAX_SHARE, (growthShare + reflationBoost) * overheatScale);
}

/** Why the money was created: GDP growth, or the population-times-wage top-up. */
export type NewHouseholdIncomeSource = "growth" | "spendingPower";

export interface NewHouseholdIncomeRow {
  /** Absent on rows recorded before spending power existed: those are growth. */
  source?: NewHouseholdIncomeSource;
  walletId: string;
  countryId: string;
  /** Anchor currency, per turn. */
  amount: number;
  /** Share of the wallet's income it is. */
  share: number;
}

/**
 * Each household wallet's new income this turn: its own income times its
 * country's share. Wallets with no income, and countries with no growth or
 * reflationary tailwind, get nothing.
 */
export function newHouseholdIncome(input: {
  wallets: readonly { accountId: string; countryId: string }[];
  /** Wages and transfers each wallet receives this turn, anchor currency. */
  incomeByWallet: ReadonlyMap<string, number>;
  /** Annual real GDP growth in percent, by country. */
  realGdpGrowthByCountry: ReadonlyMap<string, number>;
  /** Optional annual inflation rate in percent, by country. */
  inflationRateByCountry?: ReadonlyMap<string, number>;
  /** Optional annual inflation target in percent, by country. */
  targetInflationByCountry?: ReadonlyMap<string, number>;
}): NewHouseholdIncomeRow[] {
  const out: NewHouseholdIncomeRow[] = [];
  for (const w of [...input.wallets].sort((a, b) => (a.accountId < b.accountId ? -1 : 1))) {
    const inflationRatePct = input.inflationRateByCountry?.get(w.countryId);
    const targetInflationPct = input.targetInflationByCountry?.get(w.countryId);
    const share = newHouseholdIncomeShare(
      input.realGdpGrowthByCountry.get(w.countryId),
      inflationRatePct !== undefined ? { inflationRatePct, targetInflationPct } : undefined
    );
    const income = input.incomeByWallet.get(w.accountId) ?? 0;
    const amount = Number.isFinite(income) && income > 0 ? income * share : 0;
    if (amount > 0)
      out.push({ source: "growth", walletId: w.accountId, countryId: w.countryId, amount, share });
  }
  return out;
}

/** Totals by country, for the turn record and screens. */
export function newHouseholdIncomeByCountry(
  rows: readonly NewHouseholdIncomeRow[],
  source: NewHouseholdIncomeSource = "growth"
): Record<string, { amount: number; share: number }> {
  const out: Record<string, { amount: number; share: number }> = {};
  for (const r of rows) {
    if ((r.source ?? "growth") !== source) continue;
    const c = (out[r.countryId] ??= { amount: 0, share: r.share });
    c.amount += r.amount;
  }
  return out;
}

/** What a turn record keeps: anchor amounts and the share paid, by country, and the total. */
export function newHouseholdIncomeRecord(
  rows: readonly NewHouseholdIncomeRow[],
  source: NewHouseholdIncomeSource = "growth"
): {
  totalAnchor: number;
  byCountry: Record<string, { amountAnchor: number; share: number }>;
} {
  const byCountry: Record<string, { amountAnchor: number; share: number }> = {};
  for (const [countryId, v] of Object.entries(newHouseholdIncomeByCountry(rows, source)))
    byCountry[countryId] = { amountAnchor: v.amount, share: v.share };
  return {
    totalAnchor: rows
      .filter((r) => (r.source ?? "growth") === source)
      .reduce((sum, r) => sum + r.amount, 0),
    byCountry,
  };
}

/**
 * The money-created audit: what the turn planned to pay as new household
 * income against what the money-move ledger minted for it, both anchor.
 * Null when they agree within rounding; otherwise the warning to raise.
 */
export function newHouseholdIncomeAuditWarning(
  plannedAnchor: number,
  mintedAnchor: number
): string | null {
  const gap = mintedAnchor - plannedAnchor;
  if (Math.abs(gap) <= 1e-6 * Math.max(1, Math.abs(plannedAnchor))) return null;
  return `New household income audit: planned ${plannedAnchor.toFixed(2)} but the ledger minted ${mintedAnchor.toFixed(2)} (anchor)`;
}
