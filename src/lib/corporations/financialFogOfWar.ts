import { historySettlementUnavailable } from "./rules/historyFinancials";
import { roundStatementRows } from "./rules/balanceSheetRounding";
/**
 * Financial fog-of-war for public corporations.
 *
 * Public corps update displayed financials every 12 turns (one "quarter").
 * Between updates, viewers without insider access see a perturbed estimate
 * derived from the most recent quarterly snapshot.
 *
 * Exceptions (always see live data):
 *   - CEO of the corporation
 *   - CEO of a controlling parent corporation (>50% stake)
 *   - Admins
 */

import type { Financials, BalanceSheet } from "@/components/corporation/CorporationPageTypes";
import type { CorporationHistory } from "@/lib/db/types/corporationHistory";

/** Number of turns between public financial disclosures. */
export const FINANCIAL_FOG_QUARTER_TURNS = 12;

/**
 * Widest deviation any fogged figure can carry (+/-10%).
 *
 * The per-corp fogFactor must never be exposed: sharing it would make every
 * fogged number trivially invertible. Only this public envelope is safe.
 */
export const FINANCIAL_FOG_MAX_DEVIATION = 0.1;

/**
 * Deterministic fog multiplier in the range [0.90, 1.10] for a given corp and
 * quarter boundary. Changes once per quarter so the estimate is stable within
 * a quarter but shifts at each new disclosure window.
 *
 * `variant` salts the hash so a caller can draw an INDEPENDENT multiplier for
 * the same corp and quarter. That is not cosmetic: any two figures sharing one
 * factor publish their exact ratio, because the factor cancels. See
 * `applyFogToSectorPhysicals`.
 */
export function getFogFactor(corpId: string, currentTurn: number, variant = ""): number {
  const quarterBoundary = Math.floor(currentTurn / FINANCIAL_FOG_QUARTER_TURNS);
  const seed = corpId + ":" + String(quarterBoundary) + (variant ? ":" + variant : "");
  let hash = 5381;
  for (let i = 0; i < seed.length; i++) {
    hash = (((hash << 5) + hash) ^ seed.charCodeAt(i)) | 0;
  }
  // Map to [0, 1]
  const normalized = (Math.abs(hash) % 100_000) / 100_000;
  // Scale to [0.90, 1.10]
  return 0.9 + normalized * 0.2;
}

/** Apply fog to a single number value. */
function fog(value: number, factor: number): number {
  return Math.round(value * factor);
}

/**
 * Total costs per turn as shown on the Financials tab (`financials.totalCosts` / 24):
 * operating costs plus gross bond coupon expense (before natcorp subsidy).
 * History stores operating in `totalCosts`; bond interest is split out for net-income math.
 */
export {
  totalCostsPerTurnFromParts,
  historyTotalCostsPerTurn,
  realizedNetIncomePerTurn,
} from "./rules/historyFinancials";
import {
  historyTotalCostsPerTurn,
  historyNetIncomeBeforeDividends,
} from "./rules/historyFinancials";

/**
 * Return a copy of `financials` with all monetary values scaled by `factor`.
 * The scale is applied uniformly so ratios (e.g. effective margin) are preserved.
 */
export function applyFogToFinancials(financials: Financials, factor: number): Financials {
  return {
    totalRevenue: fog(financials.totalRevenue, factor),
    maintenanceCosts: fog(financials.maintenanceCosts, factor),
    laborCosts: fog(financials.laborCosts, factor),
    freightCosts: fog(financials.freightCosts ?? 0, factor),
    storeGoodsCost: fog(financials.storeGoodsCost ?? 0, factor),
    freightIncome: fog(financials.freightIncome ?? 0, factor),
    growthCosts: fog(financials.growthCosts, factor),
    marketingCosts: fog(financials.marketingCosts, factor),
    logisticsCosts: fog(financials.logisticsCosts, factor),
    rdCosts: fog(financials.rdCosts, factor),
    ceoSalaryCost: fog(financials.ceoSalaryCost, factor),
    pensionContributionCost: fog(financials.pensionContributionCost, factor),
    pensionTopUpCost: fog(financials.pensionTopUpCost, factor),
    // A count, not money. Fogging it would report a different number of schemes.
    pensionSchemesInDeficit: financials.pensionSchemesInDeficit,
    operatingCosts: fog(financials.operatingCosts, factor),
    operatingIncome: fog(financials.operatingIncome, factor),
    federalTax: fog(financials.federalTax, factor),
    stateTax: fog(financials.stateTax, factor),
    federalTaxByCountry: Object.fromEntries(
      Object.entries(financials.federalTaxByCountry).map(([k, v]) => [k, fog(v, factor)])
    ),
    // Same uniform scale per country, so the countries still add up to the
    // fogged statement; the plant count is not money and stays exact.
    ...(financials.byCountry
      ? {
          byCountry: financials.byCountry.map((c) => ({
            countryId: c.countryId,
            sectorCount: c.sectorCount,
            revenue: fog(c.revenue, factor),
            freightIncome: fog(c.freightIncome, factor),
            maintenanceCosts: fog(c.maintenanceCosts, factor),
            laborCosts: fog(c.laborCosts, factor),
            freightCosts: fog(c.freightCosts, factor),
            storeGoodsCost: fog(c.storeGoodsCost, factor),
            growthCosts: fog(c.growthCosts, factor),
            regulatoryBurden: fog(c.regulatoryBurden, factor),
            federalTax: fog(c.federalTax, factor),
            stateTax: fog(c.stateTax, factor),
            result: fog(c.result, factor),
          })),
        }
      : {}),
    bondInterestCost: fog(financials.bondInterestCost, factor),
    bankLoanInterestCost: fog(financials.bankLoanInterestCost ?? 0, factor),
    bondCouponIncome: fog(financials.bondCouponIncome, factor),
    governmentBondSubsidy: fog(financials.governmentBondSubsidy, factor),
    imfFacilityInterestPaidDaily: fog(financials.imfFacilityInterestPaidDaily, factor),
    imfFacilityInterestReceivedDaily: fog(financials.imfFacilityInterestReceivedDaily, factor),
    supplyAgreementSettlementDaily: fog(financials.supplyAgreementSettlementDaily ?? 0, factor),
    supplyAgreementUnpaidAnchor: fog(financials.supplyAgreementUnpaidAnchor ?? 0, factor),
    totalCosts: fog(financials.totalCosts, factor),
    income: fog(financials.income, factor),
    ...(financials.realizedIncome != null
      ? { realizedIncome: fog(financials.realizedIncome, factor) }
      : {}),
    ...(financials.realizedDividendPaid != null
      ? { realizedDividendPaid: fog(financials.realizedDividendPaid, factor) }
      : {}),
    ...(financials.realizedRevenueBase != null
      ? { realizedRevenueBase: fog(financials.realizedRevenueBase, factor) }
      : {}),
    ...(financials.realizedBondCouponIncome != null
      ? { realizedBondCouponIncome: fog(financials.realizedBondCouponIncome, factor) }
      : {}),
    ...(financials.realizedBondCouponExpected != null
      ? { realizedBondCouponExpected: fog(financials.realizedBondCouponExpected, factor) }
      : {}),
    realizedIncomeTurn: financials.realizedIncomeTurn,
    historicalIncomeUnavailable: financials.historicalIncomeUnavailable,
    historicalBondFeesUnavailable: financials.historicalBondFeesUnavailable,
    dividendRate: financials.dividendRate,
    effectiveDividendRate: financials.effectiveDividendRate,
    dividendPolicyRate: financials.dividendPolicyRate,
    dividendDistribution: fog(financials.dividendDistribution, factor),
    dividendIncomeReceived: fog(financials.dividendIncomeReceived, factor),
    regulatoryBurden: fog(financials.regulatoryBurden, factor),
    currentGrowthRate: financials.currentGrowthRate,
    subsidyBenefit: fog(financials.subsidyBenefit, factor),
    ...(financials.subsidyReceived != null
      ? { subsidyReceived: fog(financials.subsidyReceived, factor) }
      : {}),
    ...(financials.rivalPayout != null ? { rivalPayout: fog(financials.rivalPayout, factor) } : {}),
    ...(financials.revenueEffects
      ? {
          revenueEffects: financials.revenueEffects.map((e) => ({
            ...e,
            amount: fog(e.amount, factor),
          })),
        }
      : {}),
    ...(financials.dominanceCost != null
      ? { dominanceCost: fog(financials.dominanceCost, factor) }
      : {}),
    ...(financials.groupSupplyRebatePaid != null
      ? { groupSupplyRebatePaid: fog(financials.groupSupplyRebatePaid, factor) }
      : {}),
    ...(financials.groupSupplyRebateReceived != null
      ? { groupSupplyRebateReceived: fog(financials.groupSupplyRebateReceived, factor) }
      : {}),
    // Same uniform factor as the coupon figures they explain; issuer and turn
    // counts are facts, not money, and stay exact.
    ...(financials.sovereignCouponArrears
      ? {
          sovereignCouponArrears: financials.sovereignCouponArrears.map((row) => ({
            ...row,
            amountUnpaid: fog(row.amountUnpaid, factor),
          })),
        }
      : {}),
  };
}

/**
 * Return a copy of `balanceSheet` with monetary values scaled by `factor`.
 * Structural counts (bondCount) and rates are left unchanged.
 */
export function applyFogToBalanceSheet(balanceSheet: BalanceSheet, factor: number): BalanceSheet {
  const a = balanceSheet.assets;
  const l = balanceSheet.liabilities;
  const e = balanceSheet.equity;
  const totalAssets = fog(a.totalAssets, factor);
  const cashOnHand = fog(a.cashOnHand, factor);
  const { operatingReserveBalance, ...assets } = roundStatementRows(
    {
      totalSectorNPV: a.totalSectorNPV * factor,
      operatingReserveBalance: (a.operatingReserveBalance ?? 0) * factor,
      bondHoldingsValue: a.bondHoldingsValue * factor,
      stockHoldingsValue: a.stockHoldingsValue * factor,
      fundHoldingsValue: (a.fundHoldingsValue ?? 0) * factor,
      imfFacilityReceivablesValue: a.imfFacilityReceivablesValue * factor,
      constructionInProgressValue: (a.constructionInProgressValue ?? 0) * factor,
      techAssetValue: a.techAssetValue * factor,
      otherAssetValue: ((a.bankValuation ?? 0) + (a.bankNPV ?? 0)) * factor,
    },
    totalAssets - cashOnHand
  );
  const sectorValues = roundStatementRows(
    Object.fromEntries(a.sectorNPVs.map((row, i) => [i, row.npv * factor])),
    assets.totalSectorNPV
  );
  const imfReceivableAmounts = roundStatementRows(
    Object.fromEntries(
      a.imfFacilityReceivables.map((row, i) => [i, row.principalOutstanding * factor])
    ),
    assets.imfFacilityReceivablesValue
  );
  const totalDebt = fog(l.totalDebt, factor);
  const debtBreakdown = l.debtBreakdown
    ? roundStatementRows(
        Object.fromEntries(
          Object.entries(l.debtBreakdown).map(([key, value]) => [key, value * factor])
        ),
        totalDebt
      )
    : undefined;

  return {
    assets: {
      cashOnHand,
      sectorNPVs: a.sectorNPVs.map((s, i) => ({
        ...s,
        dailyProfit: fog(s.dailyProfit, factor),
        npv: sectorValues[i]!,
      })),
      ...assets,
      ...(a.operatingReserveBalance !== undefined && { operatingReserveBalance }),
      heldFunds: a.heldFunds?.map((h) => ({ ...h, valueAnchor: fog(h.valueAnchor, factor) })),
      imfFacilityReceivables: a.imfFacilityReceivables.map((r, i) => ({
        ...r,
        principalOutstanding: imfReceivableAmounts[i]!,
      })),
      totalPortfolioValue:
        assets.bondHoldingsValue +
        assets.stockHoldingsValue +
        assets.fundHoldingsValue +
        assets.imfFacilityReceivablesValue,
      heldBonds: a.heldBonds,
      totalAssets,
    },
    liabilities: {
      dailyCosts: fog(l.dailyCosts, factor),
      totalDebt,
      ...(debtBreakdown ? { debtBreakdown } : {}),
      dailyInterestCost: fog(l.dailyInterestCost, factor),
      bondCount: l.bondCount,
    },
    equity: {
      totalEquity: fog(e.totalEquity, factor),
      bookValue: totalAssets - totalDebt,
      marketCapitalization: fog(e.marketCapitalization, factor),
    },
  };
}

/**
 * Build a minimal "last quarterly" financials summary from a CorporationHistory
 * snapshot. Only populates the fields that history tracks; the rest are null.
 */
export function buildQuarterlySnapshot(history: CorporationHistory | null): {
  revenue: number | null;
  income: number | null;
  totalCosts: number | null;
  liquidCapital: number | null;
  marketingStrength: number | null;
  logisticsStrength: number | null;
  turn: number | null;
  currencyCode: string | null;
} {
  if (!history) {
    return {
      revenue: null,
      income: null,
      totalCosts: null,
      liquidCapital: null,
      marketingStrength: null,
      logisticsStrength: null,
      turn: null,
      currencyCode: null,
    };
  }
  return {
    revenue: history.revenue,
    income: historySettlementUnavailable(history) ? null : historyNetIncomeBeforeDividends(history),
    totalCosts: historySettlementUnavailable(history) ? null : historyTotalCostsPerTurn(history),
    liquidCapital: history.liquidCapital,
    marketingStrength: history.marketingStrength,
    logisticsStrength: history.logisticsStrength ?? null,
    turn: history.turn,
    currencyCode: history.currencyCode ?? null,
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Plants tier: physical disclosure.
 *
 * Under `marketSystemMode >= "plants"` a sector is a set of PLANTS. Capacity,
 * output and sales are physical quantities, and they are exactly the numbers a
 * rival wants before deciding whether to attack a market. They therefore need
 * the same quarterly-disclosure treatment the money figures already get — with
 * one deliberate exception, below.
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Coarse fill-rate disclosure band.
 *
 * Fill rate (sold ÷ produced) is attack-targeting intel: a rival reading
 * "running at 31%" learns the incumbent cannot defend the market and
 * exactly how much unsold capacity exists, without the ±10% degradation of
 * a money estimate. So raw ratio is owner/insider only, and outsiders get
 * one of three bands wide enough that cross-quarter watching cannot
 * reconstruct the number.
 */
export type FillRateBand = "high" | "medium" | "low";

/** Inclusive lower bound of each band, as a fraction of produced units. */
export const FILL_RATE_BAND_MIN: Record<FillRateBand, number> = {
  high: 0.8,
  medium: 0.4,
  low: 0,
};

/** Player-facing band labels. Plain language, no dashes. */
export const FILL_RATE_BAND_LABEL: Record<FillRateBand, string> = {
  high: "Selling nearly all output",
  medium: "Selling most output",
  low: "Leaving output unsold",
};

/** Short chip text for the band. */
export const FILL_RATE_BAND_SHORT: Record<FillRateBand, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

/**
 * Fill rate as a fraction in [0, 1]: the share of what a sector produced that
 * it actually sold. Null when the sector produced nothing this turn (a
 * mothballed or not-yet-online sector has no fill rate, and 0/0 must not read
 * as "selling nothing").
 */
export function computeFillRate(
  producedUnits: number | null | undefined,
  soldUnits: number | null | undefined
): number | null {
  if (producedUnits == null || soldUnits == null) return null;
  if (!Number.isFinite(producedUnits) || !Number.isFinite(soldUnits)) return null;
  if (producedUnits <= 0) return null;
  return Math.max(0, Math.min(1, soldUnits / producedUnits));
}

/** Band a fill rate falls in. Null in, null out. */
export function fillRateBand(fill: number | null | undefined): FillRateBand | null {
  if (fill == null || !Number.isFinite(fill)) return null;
  if (fill >= FILL_RATE_BAND_MIN.high) return "high";
  if (fill >= FILL_RATE_BAND_MIN.medium) return "medium";
  return "low";
}

/** The physical figures a plants-tier sector publishes. All DAILY, units-based. */
export interface SectorPhysicals {
  /** Nameplate productive capacity, output units per day (`capitalStock`). */
  capacityUnits: number | null;
  /** Units produced last turn. */
  producedUnits: number | null;
  /** Units sold last turn. */
  soldUnits: number | null;
  /** Exact advertising-ledger output, derived from produced units. */
  mediaAdvertisingCampaignUnits?: number | null;
  /** Construction in progress, ₳ — capacity paid for but not yet productive. */
  constructionInProgressAnchor: number | null;
}

/** What an outsider sees: perturbed quantities, and a band instead of a ratio. */
export interface FoggedSectorPhysicals extends SectorPhysicals {
  /** Always null for a fogged view — the exact ratio is insider-only. */
  fillRate: null;
  /** The coarse band, derived from the TRUE figures (see below). */
  fillRateBand: FillRateBand | null;
}

/**
 * The three independent multipliers a fogged physical row needs.
 * Build one per corp per quarter with `getSectorPhysicalsFogFactors`.
 */
export interface SectorPhysicalsFogFactors {
  /** Capacity + construction in progress. Shares the money factor by design. */
  base: number;
  /** Units produced. Independent of `sold`. */
  produced: number;
  /** Units sold. Independent of `produced`. */
  sold: number;
}

/**
 * Draw the physical fog factors for a corp/quarter.
 *
 * `base` matches the money-line factor: under plants, revenue is capacity x mix
 * price, so capacity and revenue must move together or the figures contradict
 * each other and disclose the true value anyway.
 *
 * `produced` and `sold` are SALTED SEPARATELY. With a single shared factor it
 * cancels in `sold / produced`, publishing the true FILL RATE the module means
 * to withhold. Independent draws break the cancellation.
 */
export function getSectorPhysicalsFogFactors(
  corpId: string,
  currentTurn: number
): SectorPhysicalsFogFactors {
  return {
    base: getFogFactor(corpId, currentTurn),
    produced: getFogFactor(corpId, currentTurn, "produced"),
    sold: getFogFactor(corpId, currentTurn, "sold"),
  };
}

/**
 * Apply the quarterly fog to one sector's physical figures.
 *
 * The band is computed from the TRUE produced and sold units, not the fogged
 * pair: the fogged pair is now deliberately inconsistent (two independent
 * factors), so deriving the band from it would let a rounding artefact at small
 * unit counts flip a rival's band for no informational reason.
 */
export function applyFogToSectorPhysicals(
  physicals: SectorPhysicals,
  factors: SectorPhysicalsFogFactors
): FoggedSectorPhysicals {
  const fogNullable = (v: number | null, f: number) => (v == null ? null : fog(v, f));
  return {
    capacityUnits: fogNullable(physicals.capacityUnits, factors.base),
    producedUnits: fogNullable(physicals.producedUnits, factors.produced),
    soldUnits: fogNullable(physicals.soldUnits, factors.sold),
    ...(physicals.mediaAdvertisingCampaignUnits !== undefined
      ? {
          mediaAdvertisingCampaignUnits: fogNullable(
            physicals.mediaAdvertisingCampaignUnits,
            factors.produced
          ),
        }
      : {}),
    constructionInProgressAnchor: fogNullable(physicals.constructionInProgressAnchor, factors.base),
    fillRate: null,
    fillRateBand: fillRateBand(computeFillRate(physicals.producedUnits, physicals.soldUnits)),
  };
}

export interface FinancialFogMeta {
  isFinancialFogOfWar: true;
  /** The turn from which the last quarterly snapshot was taken. */
  fogSourceTurn: number | null;
  /**
   * C3: the exact per-corp multiplier is NOT published. Serving it let any
   * viewer divide it back out and recover every "fogged" figure exactly. Only
   * the envelope is disclosed, so the UI can still say "estimated ±10%".
   */
  maxDeviation: number;
  /** Last known quarterly values (from history). */
  lastQuarterly: ReturnType<typeof buildQuarterlySnapshot>;
}

/**
 * Whether a corporation's books are currently public because they were leaked.
 *
 * Lives here with the rest of the fog rules rather than inline in the route: it
 * is a rule about who may read a company's financials, which is exactly what
 * this module is for, and keeping it here makes it testable on its own.
 *
 * Expressed as a turn so the exposure lapses by itself and nothing has to
 * remember to clear it. An absent or past turn means the ordinary quarterly fog
 * applies.
 */
export function booksAreExposed(
  corp: { booksExposedUntilTurn?: number | null },
  currentTurn: number
): boolean {
  const until = corp.booksExposedUntilTurn;
  if (typeof until !== "number" || !Number.isFinite(until)) return false;
  return currentTurn <= until;
}
