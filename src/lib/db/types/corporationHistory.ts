import type { ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { Shareholder } from "./corporation";
import type { QualityPillars } from "@/lib/market/brandQuality";

/**
 * Per-corporation snapshot taken each turn during turn processing.
 * Used for historical charts on the corporation detail page.
 *
 * Starting v0.2.6, every money-valued field (sharePrice, marketCap,
 * revenue, income, etc.) is denominated in `currencyCode` — which matches
 * the owning corp's `liquidCurrencyCode` at snapshot time. Pre-migration
 * entries (no currencyCode) are in ₳ (anchor). The 0.2.6 migration script
 * retroactively backfills old entries by the corp's rate at cutover.
 */
export interface CorporationHistory {
  _id: ObjectId;
  corporationId: ObjectId;
  turn: number;
  /**
   * Currency all money-valued fields in this snapshot are denominated in.
   * Missing on pre-v0.2.6 entries (those are ₳). Post-migration backfill
   * fills this in for every entry.
   */
  currencyCode?: CurrencyCode;
  /**
   * The `currencyCode` FX rate (local per 1 ₳) in effect when this row was
   * written. Readers converting this row's money fields back to ₳ MUST use
   * this rate, not the live/current rate — reconverting with today's rate
   * drifts by however much FX has moved since this turn. Missing on
   * rows written before this field existed, or when `currencyCode` itself is
   * absent (pre-forex ₳ passthrough — no conversion needed).
   */
  fxRateAtWrite?: number;
  /** Share price at snapshot time. */
  sharePrice: number;
  /** What the fundamental price was made of, per share; absent on older rows. */
  sharePriceParts?: import("@/lib/corporations/rules/lastTurnMoves").SharePriceParts;
  /** Total shares outstanding at snapshot time (for split-adjusted comparisons) */
  totalShares: number;
  /**
   * Shareholder register at snapshot time. Added so future stock splits
   * and reverse splits remain auditable even if the corporation's live
   * shareholders array is later modified. Omitted on pre-v0.2.7 entries.
   */
  shareholders?: Shareholder[];
  /**
   * Public float at snapshot time. Paired with `shareholders` above so
   * `shareholders.shares.sum + publicFloat = totalShares`.
   * Omitted on pre-v0.2.7 entries.
   */
  publicFloat?: number;
  marketCap: number;
  liquidCapital: number;
  /** Actual bank loan interest paid, in this snapshot's currency. */
  settledBankLoanInterestPaid?: number;
  settledImfInterestPaid?: number;
  settledImfInterestReceived?: number;
  settledImfPrincipalPaid?: number;
  settledImfPrincipalReceived?: number;
  imfSettlementUnavailable?: boolean;
  /** Frozen observation boundary for post-bond cash; absent on older snapshots. */
  cashSnapshotAt?: Date;
  /**
   * SOE treasury-backing reconciliation this turn, in `currencyCode` (matches
   * other money fields here; `CorpSnapshot.soeBacking` is ₳-denominated).
   * Absent on private corps, SOEs with no shortfall, and pre-migration rows.
   * `cipHeld` names the residual; capital construction is never coverable.
   */
  soeBacking?: {
    /** Total negative-liquidCapital hole at backing time. */
    shortfall: number;
    /** This turn's operating loss (positive = loss). */
    realizedLoss: number;
    /** `snapshot` = this turn's realized snapshot; `estimate` = margin fallback. */
    realizedSource: "snapshot" | "estimate";
    /** What the treasury paid. */
    covered: number;
    /** Outstanding construction-in-progress held off-cover. Explains the residual. */
    cipHeld: number;
    /** `shortfall − covered`. */
    residual: number;
  };
  /**
   * Market-making buyback escrow balance at snapshot time, in liquidCurrencyCode units. May be negative (tracked buyback debt). Snapshotted so net cash (`liquidCapital + shareEscrowBalance`) is visible per turn and escrow drift inflating gross liquidCapital is caught. Omitted on entries written before this field existed.
   */
  shareEscrowBalance?: number;
  /** Includes stores' goods resold at full value (see `storeGoodsCost`). */
  revenue: number;
  /** Stores' goods resold, inside `revenue` and `totalCosts` as cost of goods. */
  storeGoodsCost?: number;
  totalCosts: number;
  /**
   * Where `totalCosts` went this turn, in `currencyCode`. Each part is rounded on
   * write, so the parts can differ from the total by a few units. Absent on rows
   * written before it existed; those carry the total only.
   */
  costBreakdown?: import("@/lib/corporations/rules/costBreakdown").CostBreakdown;
  /** Workers across the company's sectors when the turn was recorded. Absent on older rows. */
  headcount?: number;
  income: number;
  /** Total dividend the corporation paid to all shareholders this turn, in liquidCurrencyCode units. The ledger `corp_dividend` rows are one per recipient, so a recipient's rows sum across every paying corporation and do not equal this figure. */
  dividendPaidPerTurn?: number;
  /**
   * Net dividend income (local ccy, per-turn) this corp received from holding other corps' shares, after FX spread and the 50% dividend-received-deduction tax. Reporting only: the cash was credited to liquidCapital in the dividend phase, not via `income`. Surfaced as a Financials P&L line. Absent when the corp holds no dividend-paying corp shares.
   */
  dividendIncomeReceived?: number;
  /** Pre-tax operating income minus overhead, before bond flows (currencyCode/turn). */
  incomePreDividends?: number;
  /**
   * Sum of per-sector NPVs (currencyCode). Persisted so the post-bond-turn share-price
   * recompute can reuse it without re-deriving from sectors.
   * Older snapshots lack this field.
   */
  sectorNPV?: number;
  /**
   * Funded valuation (gameConfig.fundedValuationStage >= 1): units sold this
   * turn at each sector's fixed base mix price (₳, not FX-converted). The
   * share-price growth premium reads its trend, so price moves alone are not
   * growth. Absent when the stage is off and on older snapshots.
   */
  realOutputAnchor?: number;
  /**
   * Deposit-taking banks only: deposits, deposit ceiling, branch share and
   * fill this turn (banking/rules/branchSnapshot.ts). The charter keeps only
   * current values. Absent for other companies and older rows.
   */
  bankBranch?: import("@/lib/banking/rules/branchSnapshot").BankBranchSnapshot;
  /**
   * Coupon income earned as a bond holder this turn (currencyCode/turn). Persisted so
   * the post-bond-turn share-price recompute can include it in the income
   * basis. Older snapshots lack this field.
   */
  perTurnBondCouponIncome?: number;
  /** Actual holder coupon-conversion fees, in this snapshot currency; absent when unrecorded. */
  bondCouponFxFees?: number;
  /** Cash coupon credits and issuer charges witnessed after settlement, in snapshot currency. */
  settledBondCouponIncome?: number;
  settledBondInterestPaid?: number;
  /**
   * Gross bond coupon expense on issued bonds this turn (currencyCode/turn), before natcorp
   * subsidy. Matches `financials.bondInterestCost / 24`. Older snapshots lack this
   * field — fall back to {@link perTurnBondDragOnNetIncome} for non-natcorps only.
   */
  perTurnBondInterestExpense?: number;
  /**
   * Bond interest expense this turn, zero for national enterprises (currencyCode/turn).
   * Persisted alongside perTurnBondCouponIncome for the recompute phase.
   * Older snapshots lack this field.
   */
  perTurnBondDragOnNetIncome?: number;
  /** Total corporate tax paid this turn, federal + state/regional combined plus tax on dividends received, in liquidCurrencyCode units. The ledger `corp_tax_paid` row covers operating tax only, so it is lower by the dividend-received tax. */
  corporateTaxPaid?: number;
  /** Part of `corporateTaxPaid` that is tax on dividends received, which the net dividend credit already carries (reporting currency). */
  dividendReceivedTax?: number;
  /** Currency conversion fee skimmed from foreign operating income before it reached retained income (reporting currency). */
  sectorFxSpread?: number;
  /** Federal corporate tax paid this turn, summed across all countries (currencyCode/turn). */
  federalTaxPaid?: number;
  /** State/regional corporate tax paid this turn, summed across all states/regions (currencyCode/turn). */
  stateTaxPaid?: number;
  /** Per-country federal tax paid (currencyCode/turn). Only populated when non-zero. */
  taxPaidByCountry?: Record<string, number>;
  /** Per-state/region state tax paid (currencyCode/turn). Only populated when non-zero. */
  taxPaidByState?: Record<string, number>;
  /** Federal tax from corps HQ'd in the same country as the sector (domestic). */
  taxPaidByCountryDomestic?: Record<string, number>;
  /** Federal tax from corps HQ'd elsewhere (foreign). */
  taxPaidByCountryForeign?: Record<string, number>;
  /** State tax from corps HQ'd in the same country as the sector's country. */
  taxPaidByStateDomestic?: Record<string, number>;
  /** State tax from corps HQ'd outside the sector's country. */
  taxPaidByStateForeign?: Record<string, number>;
  marketingStrength: number;
  logisticsStrength: number;
  /** R&D score after this turn; absent on older rows. */
  rdScore?: number;
  dividendRate: number;
  /** Brand loyalty 0–100 (brandLoyaltyEnabled); for the charts-tab time series. */
  brandLoyalty?: number;
  /** Revenue-weighted mean output quality 0–100 (quality pillars, Package B). */
  averageQuality?: number;
  /** Pillar scores (0-100) behind `averageQuality`; absent on older rows. */
  qualityPillars?: QualityPillars;
  /**
   * Physical output units per commodity this turn (corp-wide). Keys are
   * `CommodityType` strings. Global supply share is derived at read time from
   * `commodityFlows.supplyUnits` for the same turn.
   */
  commodityOutput?: Record<string, number>;
  /**
   * Physical output units per country and commodity this turn, recorded on
   * settled turns so country-scoped market share history stays exact for
   * multi-country producers. Absent on older rows.
   */
  commodityOutputByCountry?: Record<string, Record<string, number>>;
  /** Calculation basis for commodityOutput. Missing on rows written before ticket #1179. */
  commodityOutputBasis?: "revenue-proxy-v1" | "plants-ledger-v1" | "market-receipts-per-turn-v1";
  /** Composite credit score (0–100), same formula as bonds tab; set from turn processor. */
  creditComposite?: number;
  /** Letter rating tier (AAA … CCC). */
  creditRating?: string;
  /**
   * Per-turn margin diagnostic: revenue-weighted averages across all sectors.
   * Used to diagnose cost/revenue spikes — shows which modifier category is responsible.
   */
  marginDiagnostic?: {
    /** Revenue-weighted average effective margin (profitMargin + all mods) */
    effectiveMargin: number;
    /** Revenue-weighted commodity input modifier (from supply/demand pressure) */
    commodityInputMod: number;
    /** Revenue-weighted commodity surplus modifier */
    commoditySurplusMod: number;
    /** Revenue-weighted export-reward premium (trade into foreign deficits). Optional — absent on history rows written before Phase 5. */
    exportPremiumMod?: number;
    /** Combined inflation + debt-to-GDP + deficit modifier */
    macroMod: number;
    /** Combined state metrics modifier (unemployment, grid, corruption, etc.) */
    stateMetricsMod: number;
    /** Temporary audit value for the previous sparse state-metric margin system. */
    legacyStateMetricsMod?: number;
    /** hourlyGrowthCost / hourlyRevenue ratio */
    growthCostRatio: number;
    /** Number of sectors */
    sectorCount: number;
  };
  /**
   * Per-sector-type and state share-eligible revenue (in anchor ₳) recorded at
   * turn close so market-share history can be reconstructed for any sectorType
   * and scope (global, country, or state). Absent on older rows.
   */
  sectorRevenueByTypeState?: Array<{
    sectorType: string;
    stateId: string;
    revenueAnchor: number;
  }>;
  createdAt: Date;
}
