/**
 * Rules that reward spread-out portfolios and charge entrenched market power.
 * Only going-concern book value moves; the salvage floor
 * (`sectorBookValueAnchor`) stays put so liquidation never mints cash.
 */

export const SECTOR_DIVERSIFICATION_LOG_COEFF = 0.045;
export const SECTOR_DIVERSIFICATION_MAX_BONUS = 0.12;

export const SECTOR_CONCENTRATION_BOOK_THRESHOLD_PCT = 35;
export const SECTOR_CONCENTRATION_MAX_BOOK_DISCOUNT = 0.28;
export const SECTOR_CONCENTRATION_BOOK_EXPONENT = 1.5;

export const SECTOR_PORTFOLIO_MIN_MULTIPLIER = 0.72;
export const SECTOR_PORTFOLIO_MAX_MULTIPLIER = 1.12;

export const CHALLENGER_DIVERSIFICATION_MAX_SHARE_PCT = 20;
export const CHALLENGER_DIVERSIFICATION_MAX_BUILD_DISCOUNT = 0.18;

export interface PortfolioSectorBookInput {
  sectorType: string;
  /** Non-negative going-concern sector value (anchor or local, same unit across entries). */
  value: number;
  /** Optional national market share percentage (0..100) for this sector's (country, sectorType). */
  nationalSharePct?: number | null;
}

export interface SectorPortfolioBookAdjustment {
  /** Value-weighted effective number of distinct sector types (1 / HHI_corp). */
  effectiveSectorCount: number;
  /** Additive diversification bonus in [0, SECTOR_DIVERSIFICATION_MAX_BONUS]. */
  diversificationBonus: number;
  /** Value-weighted concentration haircut in [0, SECTOR_CONCENTRATION_MAX_BOOK_DISCOUNT]. */
  concentrationDiscount: number;
  /** Final bounded multiplier applied to aggregate sector book value. */
  netMultiplier: number;
}

function clampFinite(value: number | null | undefined, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Progressive book-value discount for a single sector position based on its
 * national share (0 at <=35%, convex ramp to 28% at 100%).
 */
export function sectorConcentrationBookDiscount(
  nationalSharePct: number | null | undefined
): number {
  const share = clampFinite(nationalSharePct, 0, 100);
  if (share <= SECTOR_CONCENTRATION_BOOK_THRESHOLD_PCT) return 0;
  const excess =
    (share - SECTOR_CONCENTRATION_BOOK_THRESHOLD_PCT) /
    (100 - SECTOR_CONCENTRATION_BOOK_THRESHOLD_PCT);
  return (
    SECTOR_CONCENTRATION_MAX_BOOK_DISCOUNT * Math.pow(excess, SECTOR_CONCENTRATION_BOOK_EXPONENT)
  );
}

/**
 * Computes the portfolio-level book-value multiplier for a corporation's sectors.
 *
 * Uses value-weighted effective sector count (`N_eff = 1 / sum(w_t^2)`) so a corp
 * cannot game diversification with tiny 0.1% stub sites, while genuinely balanced
 * multi-sector portfolios earn up to +12% book-value recognition.
 */
export function computeSectorPortfolioBookMultiplier(
  sectors: readonly PortfolioSectorBookInput[]
): SectorPortfolioBookAdjustment {
  const positive = sectors
    .map((s) => ({
      sectorType: s.sectorType,
      value: typeof s.value === "number" && Number.isFinite(s.value) ? Math.max(0, s.value) : 0,
      nationalSharePct: s.nationalSharePct ?? 0,
    }))
    .filter((s) => s.value > 0);

  if (positive.length === 0) {
    return {
      effectiveSectorCount: 0,
      diversificationBonus: 0,
      concentrationDiscount: 0,
      netMultiplier: 1,
    };
  }

  const totalValue = positive.reduce((sum, s) => sum + s.value, 0);
  const valueByType = new Map<string, number>();
  let weightedDiscount = 0;

  for (const s of positive) {
    valueByType.set(s.sectorType, (valueByType.get(s.sectorType) ?? 0) + s.value);
    weightedDiscount +=
      (s.value / totalValue) * sectorConcentrationBookDiscount(s.nationalSharePct);
  }

  let hhi = 0;
  for (const typeVal of valueByType.values()) {
    const w = typeVal / totalValue;
    hhi += w * w;
  }

  const effectiveSectorCount = hhi > 0 ? 1 / hhi : 1;
  const diversificationBonus = Math.min(
    SECTOR_DIVERSIFICATION_MAX_BONUS,
    Math.max(0, SECTOR_DIVERSIFICATION_LOG_COEFF * Math.log(Math.max(1, effectiveSectorCount)))
  );

  const netMultiplier = Math.max(
    SECTOR_PORTFOLIO_MIN_MULTIPLIER,
    Math.min(SECTOR_PORTFOLIO_MAX_MULTIPLIER, 1 + diversificationBonus - weightedDiscount)
  );

  return {
    effectiveSectorCount,
    diversificationBonus,
    concentrationDiscount: weightedDiscount,
    netMultiplier,
  };
}

/**
 * Build-cost multiplier (< 1.0 = discount) for a diversified challenger entering
 * or expanding in a sector where it currently holds less than 20% national share.
 *
 * Requires operating in at least one other distinct sector type so the discount
 * rewards cross-sector diversification and entry against entrenched monopolies.
 */
export function getDiversifiedChallengerBuildMultiplier(args: {
  targetSectorSharePct: number | null | undefined;
  distinctOtherSectorTypes: number;
}): number {
  const otherTypes = Math.max(0, Math.floor(args.distinctOtherSectorTypes || 0));
  if (otherTypes < 1) return 1;
  const share = clampFinite(args.targetSectorSharePct, 0, 100);
  if (share >= CHALLENGER_DIVERSIFICATION_MAX_SHARE_PCT) return 1;
  const fraction =
    (CHALLENGER_DIVERSIFICATION_MAX_SHARE_PCT - share) / CHALLENGER_DIVERSIFICATION_MAX_SHARE_PCT;
  return 1 - CHALLENGER_DIVERSIFICATION_MAX_BUILD_DISCOUNT * fraction;
}

export const CHALLENGER_REDISTRIBUTION_MAX_SHARE_PCT = 25;
export const CHALLENGER_REDISTRIBUTION_MAX_REVENUE_BOOST = 0.3;

export interface SectorRedistributionMember {
  sectorId: string;
  /** Non-negative hourly revenue (anchor) for this sector site. */
  hourlyRevenue: number;
  /** Older monopoly charges folded into the pool, as a share of revenue (0..1). */
  extraChargeRate?: number;
  /** National share percentage (0..100) in this (country, sectorType). */
  nationalSharePct: number;
  /** True for state-owned enterprises (exempt from surcharge and pool payouts). */
  isStateOwned?: boolean;
  /** Control group that owns the site. Payers and receivers are judged by group. */
  groupId?: string;
  /** False for the largest groups, which pay but never receive. */
  receivesAid?: boolean;
}

export interface SectorRedistributionResult {
  /** Total surcharge collected from >50% national monopolies in this (country, sectorType). */
  totalCollected: number;
  /** Total credit paid out to active <25% challengers (always <= totalCollected). */
  totalDistributed: number;
  /** What the challengers' caps leave over. The Treasury receives the charge net of payouts. */
  unspentRemainder: number;
  /** Per-sector surcharge paid (positive = cost). */
  surchargeBySectorId: Map<string, number>;
  /** Per-sector competitive credit received (positive = subsidy/cost offset). */
  creditBySectorId: Map<string, number>;
}

/** One company's paid-for plant value and its portfolio multiplier. */
export interface PortfolioCenterRow {
  value: number;
  multiplier: number;
}

/**
 * Factor that keeps the portfolio rule from raising or lowering total book
 * value: it moves value between companies and never adds any.
 */
export function portfolioBookCenter(rows: readonly PortfolioCenterRow[]): number {
  let plain = 0;
  let adjusted = 0;
  for (const row of rows) {
    if (!(row.value > 0) || !(row.multiplier > 0)) continue;
    plain += row.value;
    adjusted += row.value * row.multiplier;
  }
  return adjusted > 0 ? plain / adjusted : 1;
}

/** Smallest share of sales another industry needs before it counts as diversification. */
export const CHALLENGER_MIN_OTHER_SECTOR_SHARE = 0.05;

/** Industries other than `target` that bring in a real part of the company's sales. */
export function countRealOtherSectors(
  sites: readonly { sectorType: string; revenue: number }[],
  target: string
): number {
  const byType = new Map<string, number>();
  let total = 0;
  for (const site of sites) {
    if (!(site.revenue > 0)) continue;
    total += site.revenue;
    byType.set(site.sectorType, (byType.get(site.sectorType) ?? 0) + site.revenue);
  }
  let count = 0;
  for (const [type, revenue] of byType)
    if (type !== target && revenue >= total * CHALLENGER_MIN_OTHER_SECTOR_SHARE) count++;
  return count;
}

const MIN_SHARE_FOR_WEIGHT = 0.5;
const POOL_ROUNDS = 12;

interface PoolTaker {
  sectorId: string;
  weight: number;
  /** What this site may still receive. */
  room: number;
}

/**
 * Shares `amount` by weight, offering what one taker's cap leaves over to the
 * rest. Returns what nobody had room for.
 */
function shareByWeight(
  amount: number,
  takers: PoolTaker[],
  pay: (sectorId: string, paid: number) => void
): number {
  let left = amount;
  for (let round = 0; round < POOL_ROUNDS && left > 0; round++) {
    const open = takers.filter((e) => e.room > 0);
    const totalWeight = open.reduce((sum, e) => sum + e.weight, 0);
    if (!(totalWeight > 0)) break;
    let spent = 0;
    for (const e of open) {
      const paid = Math.min(e.room, left * (e.weight / totalWeight));
      if (!(paid > 0)) continue;
      e.room -= paid;
      spent += paid;
      pay(e.sectorId, paid);
    }
    left = Math.max(0, left - spent);
    if (!(spent > 0)) break;
  }
  return left;
}

const revenueOf = (m: SectorRedistributionMember) =>
  Number.isFinite(m.hourlyRevenue) ? Math.max(0, m.hourlyRevenue) : 0;
const groupOf = (m: SectorRedistributionMember) => m.groupId ?? m.sectorId;
const chargeOf = (m: SectorRedistributionMember) =>
  m.isStateOwned ? 0 : revenueOf(m) * Math.max(0, m.extraChargeRate ?? 0);
const mayReceive = (m: SectorRedistributionMember, payingGroups: ReadonlySet<string>) =>
  !m.isStateOwned &&
  m.receivesAid !== false &&
  revenueOf(m) > 0 &&
  m.nationalSharePct < CHALLENGER_REDISTRIBUTION_MAX_SHARE_PCT &&
  !payingGroups.has(groupOf(m));
const weightOf = (m: SectorRedistributionMember) =>
  revenueOf(m) / Math.sqrt(Math.max(MIN_SHARE_FOR_WEIGHT, m.nationalSharePct));

/**
 * Per-(country, sectorType) pool: the monopoly charge already taken at the sites
 * goes to private firms under 25% national share, capped at 30% of their revenue.
 * A group that pays a charge in this market receives nothing from it, and
 * neither does a member marked `receivesAid: false`. Smaller firms weigh more,
 * and what one firm's cap leaves over is offered to the others. Payouts never
 * exceed collections; the rest is unspent.
 */
export function computeSectorRedistributionPool(
  members: readonly SectorRedistributionMember[]
): SectorRedistributionResult {
  const surchargeBySectorId = new Map<string, number>();
  const creditBySectorId = new Map<string, number>();
  const payingGroups = new Set<string>();

  let totalCollected = 0;
  for (const m of members) {
    const charge = chargeOf(m);
    if (charge <= 0) continue;
    surchargeBySectorId.set(m.sectorId, charge);
    totalCollected += charge;
    payingGroups.add(groupOf(m));
  }

  const takers = members
    .filter((m) => mayReceive(m, payingGroups))
    .map((m) => ({
      sectorId: m.sectorId,
      weight: weightOf(m),
      room: revenueOf(m) * CHALLENGER_REDISTRIBUTION_MAX_REVENUE_BOOST,
    }));
  const left = shareByWeight(totalCollected, takers, (sectorId, paid) =>
    creditBySectorId.set(sectorId, (creditBySectorId.get(sectorId) ?? 0) + paid)
  );
  const totalDistributed = totalCollected - left;

  return {
    totalCollected,
    totalDistributed,
    unspentRemainder: left,
    surchargeBySectorId,
    creditBySectorId,
  };
}

/** Most a small company in an industry without a monopoly may receive, as a share of its sales. */
export const COUNTRY_REDISTRIBUTION_MAX_REVENUE_BOOST = 0.15;

/**
 * Second round, over one country: what the monopolies' own rivals had no room for
 * goes to small companies in its other industries. Groups that pay a charge
 * anywhere in the country receive nothing. Payouts already made count against the
 * cap, so a rival that reached the higher one is not paid again.
 */
export function shareLeftoverAcrossCountry(
  leftover: number,
  members: readonly SectorRedistributionMember[],
  alreadyPaid: ReadonlyMap<string, number>
): Map<string, number> {
  const extra = new Map<string, number>();
  if (!(leftover > 0)) return extra;
  const payingGroups = new Set<string>();
  for (const m of members) if (chargeOf(m) > 0) payingGroups.add(groupOf(m));
  const takers = members
    .filter((m) => mayReceive(m, payingGroups))
    .map((m) => ({
      sectorId: m.sectorId,
      weight: weightOf(m),
      room:
        revenueOf(m) * COUNTRY_REDISTRIBUTION_MAX_REVENUE_BOOST -
        (alreadyPaid.get(m.sectorId) ?? 0),
    }));
  shareByWeight(leftover, takers, (sectorId, paid) =>
    extra.set(sectorId, (extra.get(sectorId) ?? 0) + paid)
  );
  return extra;
}
