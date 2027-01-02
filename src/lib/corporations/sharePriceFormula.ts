/**
 * Why a share price can fall while book value is high. computeSharePrices prices a
 * corp at tangible book per share (cash + 0.75x bank equity + sector/banking NPV + builds in progress
 * + tech assets + 0.75x bonds held, minus bond debt) plus 0.5x earnings power and 0.15x a
 * growth premium; weak earnings, living off bond coupons (bondRelianceValuationPenalty) or a
 * CEO holding over 65% (insiderConcentrationMultiplier) all cut the price.
 * The concentration and index-inclusion multipliers are applied first, then the
 * per-turn path (rateLimitPrice, or the split-cooldown blend) works on that
 * already-multiplied price, capped at 35% of the persisted price per turn.
 * No company heads below the shares it owns in other companies, less its debts.
 */
/**
 * Three-component fundamental share-price formula.
 *
 * sharePrice = fundamentalValue × sentimentMultiplier × orderFlowMultiplier
 *
 * This module computes fundamentalValue only. Sentiment and order flow
 * multipliers are applied by the 15-minute price-update cron (Plan 2/3).
 *
 * Replaces the former 12-iteration cross-holdings convergence loop.
 * Cross-corp holdings now contribute via equity-method earnings adjustment
 * performed by the caller before constructing SharePriceInput.
 */
import {
  MIN_SHARE_PRICE,
  STOCK_SPLIT_PRICE_SMOOTHING_TURNS,
  STOCK_SPLIT_SMOOTHING_PREV_WEIGHT,
  FUNDAMENTAL_TANGIBLE_BOOK_WEIGHT,
  BANK_EQUITY_VALUATION_WEIGHT,
  FUNDAMENTAL_EARNINGS_POWER_WEIGHT,
  FUNDAMENTAL_GROWTH_PREMIUM_WEIGHT,
  GROWTH_PREMIUM_CAP_BUFFER,
  BOND_INCOME_SHARE_PRICE_DISCOUNT,
  BOND_INCOME_RELIANCE_THRESHOLD,
  BOND_INCOME_MAX_RELIANCE_PENALTY,
  SHARE_PRICE_MAX_TURN_MOVE,
  SHARE_PRICE_RATE_LIMIT_MIN_PREV,
  STOCK_SPLIT_PREV_ANCHOR_MAX_RATIO,
} from "@/lib/constants/corporations";
import { IMF_BAILOUT_SHARE_PRICE_MULTIPLIER } from "@/lib/imf/constants";
import type { SharePriceParts } from "@/lib/corporations/rules/lastTurnMoves";
import {
  valuesWithHeldShares,
  type HeldShares,
  type ValuedCompany,
} from "@/lib/corporations/rules/heldSharesValue";
import { indexInclusionPriceMultiplier } from "@/lib/corporations/indexOwnership";

/** Per-corp inputs to the share-price formula. All monetary fields are ₳ (anchor). */
export interface SharePriceInput {
  corpId: string;
  /** liquidCapital normalized to ₳ (tangible-book numerator). */
  liquidCapitalAnchor: number;
  /**
   * Chartered bank book equity normalized to ₳: reserves plus loans, less
   * deposits and borrowings. Bank cash is ring-fenced from liquidCapital, so
   * it must enter separately to avoid valuing an active bank as if its equity
   * had left the corporation. The formula recognizes BANK_EQUITY_VALUATION_WEIGHT
   * of this ring-fenced equity, rather than treating all of it as liquid cash.
   */
  bankEquityAnchor?: number;
  /** Sum of sector and banking NPVs (₳). Added to liquidCapital for tangible book. */
  sectorNPVAnchor: number;
  /**
   * Σ outstanding construction-in-progress across the corp's sectors (₳, P3a).
   * Added to tangible book at full value: cash that left the corp and became a
   * half-built plant is still the shareholders' asset. Without this leg, a corp
   * mid-build reads as having burned its equity and the tangible-book floor —
   * plus the rate limiter that keys off it — punishes it for investing.
   * Absent/0 for every pre-P3a corp, so the formula is unchanged for them.
   */
  constructionInProgressAnchor?: number;
  /** Total issued bond debt (₳). Subtracted from liquidCapital for tangible book. */
  issuedBondDebt: number;
  /**
   * Shares this corp owns in other corps. Not part of tangible book, because their profit
   * already counts in earnings. Less debts, they are the lowest value the price can head for.
   */
  heldShares?: readonly HeldShares[];
  /** Mark-to-market value of bonds + IMF receivables held by this corp (₳). Added to tangible book. */
  bondHoldingsAnchor: number;
  /**
   * 3-political-turn rolling average of annualised after-tax income (₳/year),
   * with equity-method additions from cross-corp holdings already applied.
   * Computed by the caller using earningsRollingAverage + applyEquityMethodEarnings.
   */
  normalizedEarningsAnchor: number;
  /**
   * Annualised bond-coupon income this corp earns as a holder (₳/year). This is
   * the bond-derived slice of {@link normalizedEarningsAnchor}; the formula
   * discounts it (interest-rate risk) and measures bond reliance from it.
   * Pass 0 for corps with no held bonds. Clamped internally to never exceed
   * total normalized earnings.
   */
  bondCouponEarningsAnchor: number;
  /**
   * Annualised bond-interest expense this corp pays as an ISSUER (₳/year,
   * >= 0). Nets against coupon income before the reliance machinery runs: a
   * corp paying more interest than it receives is a net DEBTOR, not a bond
   * fund, and must keep its operating earnings unclamped and unpenalized.
   * Absent/0 keeps prior behaviour for pure holders.
   */
  bondInterestExpenseAnchor?: number;
  /**
   * Revenue-weighted average sector growth rate for this corp (as a decimal,
   * e.g. 0.05 = 5% per year).
   */
  sectorGrowthRate: number;
  /**
   * primeRate + SECTOR_RISK_PREMIUM[corp.type]. Pre-computed by caller.
   * Must be > 0; guarded inside the formula.
   */
  costOfCapital: number;
  totalShares: number;
  /** Previous share price — used only during the post-split smoothing cooldown. */
  previousSharePrice: number;
  imfBailoutActive: boolean;
  lastShareStructureTurn?: number | null;
  /**
   * CEO's share ownership as a fraction of totalShares (0–1). Only meaningful
   * for public corps with a character CEO; pass 0 for private/NPC/natcorps.
   * Used to compute the insider-concentration valuation discount.
   */
  ceoOwnershipFraction?: number;
  /**
   * Fraction of shares held by index funds (0–1), from
   * `indexFundOwnershipFraction`. Drives the index-inclusion price premium.
   */
  indexFundOwnershipFraction?: number;
  /** True when this is a private corporation — concentration penalty does not apply. */
  isPrivate?: boolean;
  /**
   * Decade-weighted value of all unlocked tech-tree nodes (₳). Computed from
   * unlockedTechNodeIds with 50% decay per decade back from the current game year.
   * Absent / 0 ⇒ no tech asset contribution.
   */
  techAssetValueAnchor?: number;
  /**
   * Formalized subsidiaries this corp controls. Above
   * SUBSIDIARY_SPRAWL_FREE_COUNT the fundamental takes a conglomerate discount.
   */
  subsidiaryCount?: number;

  /**
   * Multiplier derived from the latest quarterly report.
   * Achievable range is [QUARTERLY_REPORT_FACTOR_MIN, QUARTERLY_REPORT_FACTOR_MAX]
   * (margin term +/-0.15, growth term +/-0.20). Absent => 1.
   */
  quarterlyReportFactor?: number;
}

export const QUARTERLY_REPORT_FACTOR_MIN = 0.65;
export const QUARTERLY_REPORT_FACTOR_MAX = 1.35;

export function clampQuarterlyReportFactor(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(QUARTERLY_REPORT_FACTOR_MIN, Math.min(QUARTERLY_REPORT_FACTOR_MAX, value));
}

/** Derive a share-price multiplier from quarterly reports. Margin vs 10% baseline and revenue growth vs prior report; clamped to [0.65, 1.35]. Returns 1 with no usable reports. */
export function quarterlyReportFactor(
  reports: { publishedTurn?: number; revenue?: number; netIncome?: number }[] | undefined
): number {
  if (!Array.isArray(reports) || reports.length === 0) return 1;
  const sorted = reports.slice().sort((a, b) => (a.publishedTurn ?? 0) - (b.publishedTurn ?? 0));
  const latest = sorted[sorted.length - 1];
  const latestRevenue = Number(latest.revenue ?? 0);
  if (!(latestRevenue > 0)) return 1;
  const latestMargin = Number(latest.netIncome ?? 0) / latestRevenue;
  const marginTerm = Math.max(-0.15, Math.min(0.15, (latestMargin - 0.1) * 0.5));
  let growthTerm = 0;
  if (sorted.length >= 2) {
    const prevRevenue = Number(sorted[sorted.length - 2].revenue ?? 0);
    if (prevRevenue > 0) {
      const growth = (latestRevenue - prevRevenue) / prevRevenue;
      growthTerm = Math.max(-0.2, Math.min(0.2, growth * 0.4));
    }
  }
  return clampQuarterlyReportFactor(1 + marginTerm + growthTerm);
}

/**
 * Compute share prices for all corps. Returns corpId → price (₳, rounded to 2dp).
 * Pure: no DB writes, no mutation of inputs. `partsByCorpId`, when given, receives
 * the per-share components (₳) behind each price before the per-turn limit.
 */
export function computeSharePrices(
  inputs: SharePriceInput[],
  currentTurn: number,
  partsByCorpId?: Map<string, SharePriceParts>
): Map<string, number> {
  const result = new Map<string, number>();
  const beforeFloor = new Map<string, ValuedCompany>();

  for (const i of inputs) {
    // Bond-income interest-rate-risk adjustments.
    // Split normalized earnings into operating vs bond-derived, discount the
    // bond slice (0.75x), and measure reliance for the graduated penalty.
    // The bond slice is NET coupons received over interest paid, floored at 0:
    // a net debtor has no bond RELIANCE, and for pure coupon-livers interest
    // expense is ~0 so gross and net agree. bondPortion is clamped to total
    // earnings so operating earnings never go negative when the current-turn
    // net-coupon figure outruns the rolling earnings average.
    const totalEarnings = Math.max(0, i.normalizedEarningsAnchor);
    const netBondIncome = Math.max(
      0,
      Math.max(0, i.bondCouponEarningsAnchor) - Math.max(0, i.bondInterestExpenseAnchor ?? 0)
    );
    const bondPortion = Math.min(netBondIncome, totalEarnings);
    const operatingEarnings = totalEarnings - bondPortion;
    const riskAdjustedEarnings = operatingEarnings + BOND_INCOME_SHARE_PRICE_DISCOUNT * bondPortion;
    const bondReliance = totalEarnings > 0 ? bondPortion / totalEarnings : 0;
    const reliancePenalty = bondRelianceValuationPenalty(bondReliance);

    // Component 1 — Tangible Book Per Share (liquidation floor).
    // Bond holdings are haircut (0.75x) for the same interest-rate / mark-to-
    // market risk that discounts coupon income above.
    // Tech assets are added at full face value — they represent the capitalized
    // value of unlocked R&D with decade-decay weighting applied upstream.
    const tangibleBook =
      i.liquidCapitalAnchor +
      BANK_EQUITY_VALUATION_WEIGHT * (i.bankEquityAnchor ?? 0) +
      i.sectorNPVAnchor +
      Math.max(0, i.constructionInProgressAnchor ?? 0) +
      (i.techAssetValueAnchor ?? 0) +
      BOND_INCOME_SHARE_PRICE_DISCOUNT * i.bondHoldingsAnchor -
      i.issuedBondDebt;
    const tangibleBookPerShare = i.totalShares > 0 ? Math.max(0, tangibleBook) / i.totalShares : 0;

    // Component 2 — Earnings Power Per Share (on risk-adjusted earnings)
    const earningsPowerPerShare =
      i.totalShares > 0 && i.costOfCapital > 0
        ? riskAdjustedEarnings / i.costOfCapital / i.totalShares
        : 0;

    // Component 3 — Growth Premium Per Share (Gordon Growth Model terminal value)
    const gCapped = Math.min(
      Math.max(0, i.sectorGrowthRate),
      i.costOfCapital - GROWTH_PREMIUM_CAP_BUFFER
    );
    const growthPremiumPerShare =
      i.totalShares > 0 && gCapped > 0 && i.costOfCapital > gCapped
        ? (riskAdjustedEarnings * gCapped) / (i.costOfCapital - gCapped) / i.totalShares
        : 0;

    // The graduated reliance penalty hits the income-derived components only —
    // the tangible-book floor already reflects the holdings haircut.
    const earningsComponent =
      (FUNDAMENTAL_EARNINGS_POWER_WEIGHT * earningsPowerPerShare +
        FUNDAMENTAL_GROWTH_PREMIUM_WEIGHT * growthPremiumPerShare) *
      reliancePenalty;

    // Applied to the fundamental before the rate limiter so the price converges to the discounted value instead of compounding through the previous-price anchor.
    const fundamentalValue =
      (FUNDAMENTAL_TANGIBLE_BOOK_WEIGHT * tangibleBookPerShare + earningsComponent) *
      subsidiarySprawlMultiplier(i.subsidiaryCount ?? 0) *
      clampQuarterlyReportFactor(i.quarterlyReportFactor ?? 1);

    // Insider-concentration discount: smooth quadratic penalty on public corps
    // where the character CEO holds > INSIDER_CONCENTRATION_THRESHOLD of all shares.
    // Ramps from 0% at the threshold to -30% at 100% ownership.
    const concentrationMultiplier = insiderConcentrationMultiplier(
      i.ceoOwnershipFraction ?? 0,
      i.isPrivate ?? false
    );

    // Index-inclusion premium: the mirror of the concentration
    // discount. A broad passive holder base is a firmer bid under the stock, so
    // it earns a bounded premium. Private corps have no float for a fund to
    // hold, so they are exempt exactly as they are from the discount.
    const inclusionMultiplier =
      (i.isPrivate ?? false) ? 1 : indexInclusionPriceMultiplier(i.indexFundOwnershipFraction ?? 0);

    // Both multipliers belong INSIDE the limiter's price space. The persisted
    // previous price already carries them, so rate-limiting the unmultiplied
    // fundamental against it compared two different scales: with M < 1/1.35 the
    // up-ceiling bound every turn and the price decayed by 1.35 * M per turn
    // (corp 44: M = 0.7011, ratio 0.9465 for 18 turns) until it fell to the
    // ₳1.00 limiter floor and snapped back to M x fundamental in one turn.
    const valueBeforeFloor = fundamentalValue * concentrationMultiplier * inclusionMultiplier;

    if (partsByCorpId && i.totalShares > 0) {
      const scale =
        subsidiarySprawlMultiplier(i.subsidiaryCount ?? 0) *
        clampQuarterlyReportFactor(i.quarterlyReportFactor ?? 1) *
        concentrationMultiplier *
        inclusionMultiplier;
      // Book value below zero adds nothing to the price, so neither do its parts.
      const book =
        tangibleBook > 0 ? (FUNDAMENTAL_TANGIBLE_BOOK_WEIGHT * scale) / i.totalShares : 0;
      const income = scale * reliancePenalty;
      partsByCorpId.set(i.corpId, {
        cash: i.liquidCapitalAnchor * book,
        sites: (i.sectorNPVAnchor + Math.max(0, i.constructionInProgressAnchor ?? 0)) * book,
        holdings:
          (BANK_EQUITY_VALUATION_WEIGHT * (i.bankEquityAnchor ?? 0) +
            (i.techAssetValueAnchor ?? 0) +
            BOND_INCOME_SHARE_PRICE_DISCOUNT * i.bondHoldingsAnchor) *
          book,
        debt: -i.issuedBondDebt * book,
        earnings: FUNDAMENTAL_EARNINGS_POWER_WEIGHT * earningsPowerPerShare * income,
        growth: FUNDAMENTAL_GROWTH_PREMIUM_WEIGHT * growthPremiumPerShare * income,
      });
    }

    beforeFloor.set(i.corpId, {
      value: valueBeforeFloor * i.totalShares,
      owed: i.issuedBondDebt + Math.max(0, -i.liquidCapitalAnchor),
      totalShares: i.totalShares,
      heldShares: i.heldShares ?? [],
    });
  }

  const values = valuesWithHeldShares(beforeFloor);
  for (const i of inputs) {
    const multipliedFundamental = i.totalShares > 0 ? values.get(i.corpId)! / i.totalShares : 0;
    const parts = partsByCorpId?.get(i.corpId);
    if (parts)
      parts.heldShares =
        multipliedFundamental - beforeFloor.get(i.corpId)!.value / Math.max(1, i.totalShares);

    // Post-split smoothing: bias toward the pre-computed split price for
    // STOCK_SPLIT_PRICE_SMOOTHING_TURNS turns so the new equilibrium is
    // reached gradually rather than in one snap.
    const turnsSinceSplit =
      i.lastShareStructureTurn != null ? currentTurn - i.lastShareStructureTurn : Infinity;
    const inSplitCooldown =
      turnsSinceSplit >= 0 && turnsSinceSplit <= STOCK_SPLIT_PRICE_SMOOTHING_TURNS;

    // Split cooldown skips the per-turn limiter (it has stronger smoothing);
    // clamp the prev-price anchor to STOCK_SPLIT_PREV_ANCHOR_MAX_RATIO of the
    // fresh multipliedFundamental so both sides share the post-multiplier scale
    // and an intra-turn pumped live price cannot blend into the new fundamental.
    // Honest splits rescale price and fundamentals by the same ratio, so the
    // clamp never binds.
    const clampedPrev = clampSplitCooldownPrevAnchor(i.previousSharePrice, multipliedFundamental);
    const rawPrice = inSplitCooldown
      ? STOCK_SPLIT_SMOOTHING_PREV_WEIGHT * clampedPrev +
        (1 - STOCK_SPLIT_SMOOTHING_PREV_WEIGHT) * multipliedFundamental
      : rateLimitPrice(multipliedFundamental, i.previousSharePrice);

    const clampedPrice = Math.max(
      MIN_SHARE_PRICE,
      Number.isFinite(rawPrice) ? rawPrice : MIN_SHARE_PRICE
    );
    const finalPrice = i.imfBailoutActive
      ? Math.round(clampedPrice * IMF_BAILOUT_SHARE_PRICE_MULTIPLIER * 100) / 100
      : Math.round(clampedPrice * 100) / 100;

    result.set(i.corpId, finalPrice);
  }

  return result;
}

/**
 * Per-turn share-price rate limiter.
 *
 * Clamps `rawPrice` to within ±{@link SHARE_PRICE_MAX_TURN_MOVE} of `prevPrice`
 * so the fundamental price can never jump/collapse more than 35% in a single
 * turn. Callers pass the concentration/index-inclusion-adjusted fundamental and
 * the persisted previous price, so both sides of the comparison carry the same
 * multipliers. This kills the equity knife-edge: when issued bond debt
 * ≈ total assets, the tangible-book floor flips through zero and the raw
 * fundamental snaps ~200x in one turn. The move direction is preserved and the price still converges to
 * the true fundamental, just over several turns.
 *
 * Two guards:
 *   - The caller must NOT apply this on the post-stock-split cooldown path (that
 *     path has its own stronger smoothing).
 *   - Skipped when `prevPrice <= {@link SHARE_PRICE_RATE_LIMIT_MIN_PREV}` ($1.00)
 *     so genuinely-recovering penny corps aren't pinned near the floor.
 */
/**
 * Clamp the split-cooldown previous-price anchor to a sane band around the
 * freshly computed fundamentalValue:
 *   [fundamentalValue / K, fundamentalValue * K], K = STOCK_SPLIT_PREV_ANCHOR_MAX_RATIO.
 *
 * Returns prevPrice untouched when fundamentalValue is not positive/finite
 * (a zero-fundamental corp has no meaningful band and the MIN_SHARE_PRICE
 * floor handles it downstream).
 */
export function clampSplitCooldownPrevAnchor(prevPrice: number, fundamentalValue: number): number {
  if (!Number.isFinite(prevPrice)) return prevPrice;
  if (!Number.isFinite(fundamentalValue) || fundamentalValue <= 0) return prevPrice;
  const upper = fundamentalValue * STOCK_SPLIT_PREV_ANCHOR_MAX_RATIO;
  const lower = fundamentalValue / STOCK_SPLIT_PREV_ANCHOR_MAX_RATIO;
  return Math.min(upper, Math.max(lower, prevPrice));
}

export function rateLimitPrice(rawPrice: number, prevPrice: number): number {
  if (!Number.isFinite(rawPrice) || !Number.isFinite(prevPrice)) return rawPrice;
  if (prevPrice <= SHARE_PRICE_RATE_LIMIT_MIN_PREV) return rawPrice;
  const maxUp = prevPrice * (1 + SHARE_PRICE_MAX_TURN_MOVE);
  const maxDown = prevPrice * (1 - SHARE_PRICE_MAX_TURN_MOVE);
  return Math.min(maxUp, Math.max(maxDown, rawPrice));
}

/**
 * Insider-concentration share-price discount.
 *
 * Public corps where the character CEO personally holds more than
 * INSIDER_CONCENTRATION_THRESHOLD of all shares receive a quadratic price
 * penalty that reaches -30% at 100% CEO ownership.
 *
 * Private corps and non-character-CEO corps are exempt.
 */
export const INSIDER_CONCENTRATION_THRESHOLD = 0.65;
export const INSIDER_CONCENTRATION_MAX_PENALTY = 0.3;

export function insiderConcentrationMultiplier(
  ceoOwnershipFraction: number,
  isPrivate: boolean
): number {
  if (isPrivate || ceoOwnershipFraction <= INSIDER_CONCENTRATION_THRESHOLD) return 1;
  const span = 1 - INSIDER_CONCENTRATION_THRESHOLD;
  const over = Math.min(ceoOwnershipFraction, 1) - INSIDER_CONCENTRATION_THRESHOLD;
  const t = span > 0 ? over / span : 1;
  return 1 - INSIDER_CONCENTRATION_MAX_PENALTY * t * t;
}

/**
 * Gentle conglomerate valuation discount only beyond large subsidiary groups:
 * free up to 12 subsidiaries, then linear to -15% at 24 subsidiaries, flat beyond.
 */
export const SUBSIDIARY_SPRAWL_FREE_COUNT = 12;
export const SUBSIDIARY_SPRAWL_CAP_COUNT = 24;
export const SUBSIDIARY_SPRAWL_MAX_PENALTY = 0.15;

export function subsidiarySprawlMultiplier(subsidiaryCount: number): number {
  if (!(subsidiaryCount > SUBSIDIARY_SPRAWL_FREE_COUNT)) return 1;
  const over =
    Math.min(subsidiaryCount, SUBSIDIARY_SPRAWL_CAP_COUNT) - SUBSIDIARY_SPRAWL_FREE_COUNT;
  const span = SUBSIDIARY_SPRAWL_CAP_COUNT - SUBSIDIARY_SPRAWL_FREE_COUNT;
  return 1 - SUBSIDIARY_SPRAWL_MAX_PENALTY * (over / span);
}

/**
 * Graduated valuation penalty for over-reliance on bond-coupon income.
 *
 * Returns a multiplier in [{@link BOND_INCOME_MAX_RELIANCE_PENALTY}, 1]:
 *   - reliance ≤ {@link BOND_INCOME_RELIANCE_THRESHOLD} → 1.0 (no penalty)
 *   - ramps linearly to {@link BOND_INCOME_MAX_RELIANCE_PENALTY} at reliance = 1.0
 *
 * No cliff at the threshold, so a corp can't dodge the penalty by sitting just
 * under it. `reliance` is the bond-coupon share of normalized net income (0..1).
 */
export function bondRelianceValuationPenalty(reliance: number): number {
  if (!(reliance > BOND_INCOME_RELIANCE_THRESHOLD)) return 1;
  const span = 1 - BOND_INCOME_RELIANCE_THRESHOLD;
  const over = Math.min(reliance, 1) - BOND_INCOME_RELIANCE_THRESHOLD;
  const t = span > 0 ? over / span : 1;
  return 1 - t * (1 - BOND_INCOME_MAX_RELIANCE_PENALTY);
}

/** One prior sector-NPV observation for the trailing-growth estimator. */
export interface SectorNpvPrior {
  turn: number;
  /** Same currency as `currentSectorNpv` — only the ratio is used. */
  sectorNpv: number;
}

/**
 * Annualized trailing growth rate for the Gordon-growth premium input.
 *
 * The CEO growth slider no longer buys capacity under plants mode, so feeding
 * it to the premium would pay an unearned premium for a dead setting. This
 * estimates g from the geometric per-turn growth of sector NPV from the oldest
 * usable prior to the current turn, scaled to an annual rate. The formula's own
 * cap (g <= costOfCapital - {@link GROWTH_PREMIUM_CAP_BUFFER}) still binds
 * downstream, and the ±35% per-turn rate limiter damps single-turn noise.
 *
 * Fail-closed: missing/non-positive history, a non-positive current value,
 * or a non-positive span all return 0, which is the premium's neutral value.
 */
export function annualizedTrailingGrowthRate(
  currentSectorNpv: number,
  priorsOldestFirst: SectorNpvPrior[],
  currentTurn: number,
  turnsPerYear: number
): number {
  if (!Number.isFinite(currentSectorNpv) || currentSectorNpv <= 0) return 0;
  if (!Number.isFinite(currentTurn) || !Number.isFinite(turnsPerYear) || turnsPerYear <= 0)
    return 0;
  const usable = priorsOldestFirst.filter(
    (p) => Number.isFinite(p.turn) && Number.isFinite(p.sectorNpv) && p.sectorNpv > 0
  );
  if (usable.length === 0) return 0;
  const oldest = usable[0];
  const span = currentTurn - oldest.turn;
  if (!(span >= 1)) return 0;
  const perTurn = Math.pow(currentSectorNpv / oldest.sectorNpv, 1 / span) - 1;
  if (!Number.isFinite(perTurn) || perTurn <= 0) return 0;
  return perTurn * turnsPerYear;
}
