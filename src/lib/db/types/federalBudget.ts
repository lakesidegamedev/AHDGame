import type { IncomeTaxBatchReceipt } from "@/lib/db/types/incomeTax";
import type { HouseholdFiscalControls } from "@/lib/resetMetrics/rules/householdSources";
import type { IncomeShares } from "@/lib/budget/rules/incomeTaxTiers";
import type { ObjectId } from "mongodb";

import type {
  EconomicSystemTarget,
  JurisdictionMode,
  LawImplementationMode,
} from "@/lib/db/types/legislation";
import type { AgingCostPressure } from "@/lib/societyPressures/rules/agingCosts";
import type {
  SubhourGrowthMetricBase,
  SubhourInflationBase,
  SubhourStepStamp,
} from "./turnShapeMirrors";

export type CreditRating = "AAA" | "AA" | "A" | "BBB" | "BB" | "B" | "CCC";

export type BudgetDocumentId = "federal" | "UK" | string;

export type CurrencyCode = "USD" | "GBP" | string;

export interface FederalRevenue {
  incomeTax: number;
  /** Tax collected from corps HQ'd in this country. */
  domesticCorporateTax: number;
  /** Tax collected from corps HQ'd elsewhere operating in this country. */
  foreignCorporateTax: number;
  payrollTax: number;
  tariffs: number;
  salesTax: number; // Default $0
  /**
   * DE Solidaritätszuschlag — surcharge on income tax owed. Computed as
   * `incomeTax × solidaritySurcharge / 100`. Other countries: undefined / 0.
   */
  solidaritySurcharge?: number;
  /**
   * CN 土地增值税 (Land Value-Added Tax) — capital-gains levy on real-estate
   * transactions. Computed against a real-estate-sector proxy base.
   * Other countries: undefined / 0.
   */
  landValueAddedTax?: number;
  /**
   * CN 城市维护建设税 (Urban Maintenance & Construction Tax), a surcharge on
   * VAT receipts funding municipal infrastructure, computed as
   * `salesTax × urbanMaintenanceTax / 100`. Other countries: undefined / 0.
   */
  urbanMaintenanceTax?: number;
  /**
   * Stamp Duty — small-rate tax on documented transactions (securities trades,
   * contracts, property transfers). Used by CN 印花税 and IE Stamp Duty.
   * Computed against a GDP-derived documented-transactions proxy.
   * Other countries: undefined / 0.
   */
  stampDuty?: number;
  /**
   * IE Universal Social Charge — separate levy on gross wages above thresholds.
   * Computed as `wagesAndSalaries × universalSocialCharge / 100`.
   * Other countries: undefined / 0.
   */
  universalSocialCharge?: number;
  /**
   * IE Capital Gains Tax — 33% statutory rate on realized gains.
   * Computed against a 3%-of-GDP proxy for annual realized capital gains.
   * Other countries: undefined / 0.
   */
  capitalGainsTax?: number;
  /**
   * IE Excise Duty — multiplier-framed dial (100 = baseline) for alcohol /
   * tobacco / fuel duties. Computed against a 1.5%-of-GDP calibration base.
   * Other countries: undefined / 0.
   */
  exciseDuty?: number;
  /**
   * IE Local Property Tax: Revenue Commissioners-administered annual charge, collected nationally. Computed against a band-averaged residential base (0.5x GDP) so the 0.18% mid-band rate yields ~EUR 500M/year. Other countries: undefined / 0. Distinct from StateRevenue.propertyTax used by US/UK/JP state budgets.
   */
  propertyTax?: number;
  /** Production-method-aware carbon tax receipts (real emitting corps + netted background base). */
  carbonTax?: number;
  /** Resource extraction and energy windfall profits surcharge (real corps + netted background base). */
  resourceWindfallTax?: number;
  /** Digital services and platform turnover tax (real tech/telecom/media corps + netted background base). */
  digitalServicesTax?: number;
  /** Bank and financial sector balance-sheet levy (private banks + financial corps + netted background base). */
  bankLevy?: number;
  /** Inheritance and estate transfer tax on household wealth transfers. */
  estateTax?: number;
  /** Annual net wealth tax on top-tier household net worth above exemption thresholds. */
  wealthTax?: number;
  healthcareIncome: number;
  /**
   * Political-legislation v2 law revenue (spec §5.1): Σ annualRevenueV2 over
   * unrepealed national enacted laws, RECOMPUTED FROM SCRATCH on every sync
   * (idempotency rule: never folded into the carried-forward `other`). It is
   * a legislated fiscal extraction, so it is tax-like and sits inside the era
   * revenue cap (ruling #14).
   */
  lawRevenue?: number;
  /**
   * Automation levies paid by companies straight into Treasury cash, annualised from the latest
   * turn. Shown for visibility only: the cash is already credited at collection, so it is not
   * part of `total`.
   */
  automationLevy?: number;
  /** Monopoly charge kept by the Treasury, annualised. Paid on collection, so not part of `total`. */
  monopolyCharge?: number;
  /**
   * Gross receipts subject to the era Laffer cap: ordinary taxes plus
   * tax-like enacted-law revenue, before compression. Exposed so fiscal UI can
   * explain a cap without implying public-enterprise income was lost.
   */
  taxLikeRevenue?: number;
  /** Tax-like receipts after the era Laffer cap; equals taxLikeRevenue when off/below knee. */
  taxLikeRevenueAfterCap?: number;
  /** Revenue removed by the era cap; zero when the cap is inactive or below its knee. */
  revenueCapReduction?: number;
  other: number;
  total: number;
}

export interface FederalTaxRates {
  /** Legacy aggregate retained for old saves and historical readouts. */
  incomeTax: number;
  incomeTaxLow?: number;
  incomeTaxMiddle?: number;
  incomeTaxHigh?: number;
  capitalGainsTaxLow?: number;
  capitalGainsTaxMiddle?: number;
  capitalGainsTaxHigh?: number;
  /** Rate applied to corps HQ'd in this country. */
  domesticCorporateTax: number;
  /** Rate applied to corps HQ'd elsewhere. All-or-nothing — no country targeting. */
  foreignCorporateTax: number;
  payrollTax: number;
  tariffs: number;
  salesTax: number; // Default 0%
  /**
   * DE Solidaritätszuschlag — percentage applied to income tax owed (not income).
   * Stored as a plain percentage (e.g. 5.5 means 5.5% of incomeTax revenue).
   * Other countries: undefined / 0.
   */
  solidaritySurcharge?: number;
  /**
   * CN 土地增值税 (Land Value-Added Tax) rate. Stored as a plain percentage.
   * Applied to a real-estate-sector proxy base in `calculateFederalRevenue`.
   * Other countries: undefined / 0.
   */
  landValueAddedTax?: number;
  /**
   * CN 城市维护建设税 (Urban Maintenance & Construction Tax) rate. Stored as a
   * plain percentage applied as a surcharge on the salesTax (VAT) revenue line.
   * Other countries: undefined / 0.
   */
  urbanMaintenanceTax?: number;
  /**
   * CN 印花税 (Stamp Duty) rate. Stored as a plain percentage applied to a
   * GDP-derived documented-transactions proxy.
   * Other countries: undefined / 0.
   */
  stampDuty?: number;
  /**
   * IE USC rate (percentage applied to wages base). Other countries: undefined / 0.
   */
  universalSocialCharge?: number;
  /**
   * IE CGT rate (percentage applied to a 3%-of-GDP realised-gains proxy).
   * Other countries: undefined / 0.
   */
  capitalGainsTax?: number;
  /**
   * IE Excise multiplier (100 = baseline calibration; not a true percentage).
   * Other countries: undefined / 0.
   */
  exciseDuty?: number;
  /**
   * IE Local Property Tax rate (percentage applied to a band-averaged
   * residential property base: 0.5× GDP, calibrated so the statutory
   * 0.18% mid-band rate yields ~€500M/year). Other countries: undefined / 0.
   * Federal-level only — the state-level StateTaxRates.propertyTax remains
   * separate.
   */
  propertyTax?: number;
  /** Universal Carbon Tax (0-35%, step 0.5%). Production-method-aware: zero-emission energy pays 0%. */
  carbonTax?: number;
  /** Universal Resource & Windfall Profits Tax (0-40%, step 1%) on extraction and energy profits. */
  resourceWindfallTax?: number;
  /** Universal Digital Services Tax (0-15%, step 0.5%) on digital and platform revenues. */
  digitalServicesTax?: number;
  /** Universal Bank & Financial Sector Levy (0-3%, step 0.1%) on banking liabilities. */
  bankLevy?: number;
  /** Universal Inheritance & Estate Tax (0-60%, step 1%) on intergenerational wealth transfers. */
  estateTax?: number;
  /** Universal Net Wealth Tax (0-5%, step 0.25%) on top-tier household net worth. */
  wealthTax?: number;
}

/**
 * Tax bases - the economic values that get taxed.
 *
 * **Currency:** Post-v0.2.6, all fields are denominated in the owning country's
 * currency (USD for US, GBP for UK, JPY for JP, etc.). Not ₳.
 *
 * The turn processor (`corporation/index.ts`) normalizes each corp's operating
 * income to ₳ across the accumulation phase (since corp currencies differ), then
 * multiplies by the country's FX rate when writing `domesticCorporateProfits` /
 * `foreignCorporateProfits` so the stored value lands in country currency.
 * `budget/revenue.ts` then computes revenue as `taxRate% × taxBase`, with both
 * sides in the same country currency.
 */
export interface FederalTaxBases {
  taxableIncome: number; // Total taxable income in the economy
  /** Corporate profits from corps HQ'd in this country. */
  domesticCorporateProfits: number;
  /** Corporate profits from corps HQ'd elsewhere operating in this country. */
  foreignCorporateProfits: number;
  wagesAndSalaries: number; // Total wages subject to payroll tax
  importValue: number; // Total value of imports
  taxableSales: number; // Total taxable consumer spending
}

/** Growth rates that affect tax bases (annual percentage) */
export interface EconomicGrowthFactors {
  gdpGrowth: number; // Overall GDP growth rate
  wageGrowth: number; // Wage growth rate
  inflationRate: number; // Inflation rate
  tradeGrowth: number; // Import/export growth
  lastUpdated: Date;

  /**
   * Country household price level relative to the world's launch/reset level
   * (`1` = baseline). Advanced from settled CPI with partial pass-through.
   * It is a readout for real purchasing power, never an input to CPI.
   */
  householdPriceIndex?: number;
  /** Adaptive consumer expected annual CPI (%) anchored by central-bank credibility and guidance. */
  expectedInflation?: number;
  /** Signed consecutive turn streak outside the price-stability band (+ high, - deflation). */
  offTargetInflationStreak?: number;

  // ── Command-economy readouts (P1+) ────────────────────────────────────────
  // Present only for planned economies while `commandEconomyEnabled` is on;
  // undefined for market economies / flag off. See @/lib/economy/commandEconomyState.
  /** Accumulated forced savings — money issued (mainly as wages) that finds no
   *  goods to buy at administered prices. Household-currency units. */
  monetaryOverhang?: number;
  /** Goods scarcity at administered prices, 0 (abundant) → 100 (acute), derived
   *  from the demand-vs-supply gap and the overhang relative to the money stock. */
  shortageIndex?: number;
  /** Observed country commodity demand-vs-supply gap, percent of supply
   *  (0 = balanced, capped at 500 = acute), aggregated from the prior turn's
   *  basis-explicit country ledger rows. Present only when the ledger tier is
   *  active and at least one valid observation exists; the command economy
   *  phase `$unset`s it otherwise, so cold start and tier changes need no
   *  migration. Diagnostic readout: the shortage kernel consumes it same-turn
   *  and falls back to overhang-only when absent. See
   *  countryPhysicalDemandSupplyGapPct in @/lib/economy/rules. */
  physicalDemandSupplyGapPct?: number;
  /** Shadow (black-market / swap-rate) premium over the official price/FX, as a
   *  fraction (0.3 = +30%). Rises with overhang + shortage, falls with tolerance. */
  blackMarketPremium?: number;
  /** Fraction of activity that has fled into the informal / second economy,
   *  0 → 1. Absorbs overhang; scaled by the repression-vs-tolerance lever. */
  secondEconomyShare?: number;
  /** Command Economy v2 (P0): the STORED, endogenous marketization level
   *  (0 command → 100 market). Seeded from the era schedule the first turn, then
   *  drifted each turn on black-market pressure + SOE performance + policy stance.
   *  Present only for planned economies while `commandEconomyEnabled` is on; the
   *  turn engine hydrates the in-process registry from this field. */
  marketizationLevel?: number;
  /** A legislated economic system (`economic_system_reform` provision). While
   *  present the turn engine ramps `marketizationLevel` toward `targetLevel`,
   *  then holds it there with weak gravity in place of the era schedule. */
  economicReform?: {
    target: EconomicSystemTarget;
    targetLevel: number;
    enactedTurn: number;
    /** Turn the dial first reached the target; null while the ramp runs. */
    reachedAtTurn?: number | null;
    billId?: string;
  };

  // ── Command Economy v2 (P1): active Gosbank (directed credit + soft budgets) ─
  /** Effective per-country budget-softness dial, 0 (hard: insolvent SOEs fold)
   *  → 1 (soft: losses persist, SOE spared). Written each turn by the command
   *  economy phase from the NPP Gosbank posture (or a P2 player override); read
   *  by `nppInsolvencyDissolution` to decide whether an insolvent SOE folds. */
  budgetSoftness?: number;
  /** P3: the LIVE government-reformism [−1, 1] that fed the marketization
   *  policy-stance term this turn, resolved from the elected ruling party's
   *  economic position (falling back to the NPP-brain stance). Persisted so the
   *  dashboard's marketization-driver readout reflects who actually governs,
   *  not just the NPP estimate. Readout only. */
  governmentReformism?: number;
  /** Per-sector directed credit allocated by Gosbank this turn (sector →
   *  household-currency amount). A readout of the allocation vector that raised
   *  each SOE's capacity/output; the P2 Gosbank panel will surface it. */
  directedCredit?: Record<string, number>;
  /** Monetized issuance this turn — the slice of directed credit NOT covered by
   *  real savings, which fed the monetary-overhang accumulator (the growth-vs-
   *  shortage tradeoff). Readout only. */
  directedCreditIssuance?: number;
  /** Plants tier: the slice of this turn's directed credit that bought back
   *  worn-out SOE capacity rather than funding growth (the replacement floor).
   *  Split out from the total because it does NOT answer to the Chair's
   *  `creditAggressiveness` lever: upkeep is not investment, and an SOE has no
   *  other channel to replace depreciation. At a zero-aggressiveness posture
   *  this is the entire credit bill, which is why the Gosbank keeps printing
   *  with the investment budget switched off. Readout only. */
  directedCreditUpkeep?: number;
  /** Command Economy v2 (internal repression): the HONORED internal-repression
   *  level [0, 1] the turn applied this turn (0 none … 1 heavy). Resolved from
   *  the player `repressionDirective` > NPP `commandStance.internalRepression` >
   *  default. Higher repression forces the black market down (easing marketization
   *  drift) but burns regime legitimacy — see `repressionLegitimacyCost`. Present
   *  only for planned economies while `commandEconomyEnabled` is on. */
  internalRepression?: number;
  /** Signed per-turn popular-legitimacy COST of this turn's repression, in
   *  [-1, 0]. Climbs with repression × shortage (repressing amid empty shelves is
   *  a pressure cooker). Recomputed and re-applied to `popularLegitimacy` by the
   *  one-party legitimacy phase; persisted here as a dashboard readout. */
  repressionLegitimacyCost?: number;
  /** Black-market pressure BEFORE repression (0..1) — what the marketization
   *  drift would have seen with no repression. Readout, for the dashboard to show
   *  how far repression forced the black market down. */
  blackMarketPressureBase?: number;
  /** Black-market pressure AFTER repression (0..1) — the value that actually fed
   *  the marketization drift this turn. Readout. */
  blackMarketPressureEffective?: number;
  /** Command Economy v2 SEAM: a player (head of government / Gosbank chair)
   *  internal-repression directive overriding the NPP-brain default. When present,
   *  the command economy phase honors `level` instead of the derived
   *  `commandStance.internalRepression`. */
  repressionDirective?: {
    /** 0 (no repression) → 1 (heavy). */
    level?: number;
    /** Last turn this directive was written (audit / staleness readout). */
    setOnTurn?: number;
    /** Character id of the official who set it (audit). */
    setByCharacterId?: string;
  };
  /** P2 SEAM: a player Gosbank Chair's directive overriding the NPP-brain
   *  defaults. When present, the command economy phase honors these instead of
   *  the government's derived `commandStance`. Absent → NPP brain runs Gosbank. */
  gosbankDirective?: {
    /** 0 (restrained) → 1 (flood the SOEs with cheap credit). */
    creditAggressiveness?: number;
    /** 0 (hard budgets) → 1 (soft budgets). */
    budgetSoftness?: number;
    /**
     * Command Economy v2 (P2): a player Gosbank Chair's explicit per-sector
     * directed-credit weighting (sector → relative weight, any non-negative
     * scale). When present and non-empty, the turn engine allocates the credit
     * budget by THESE weights instead of the automatic under-performer weighting
     * — this is the "pick the winners" lever. Absent → automatic allocation.
     */
    sectorCredit?: Record<string, number>;
    /** Last turn this directive was written (audit / staleness readout). */
    setOnTurn?: number;
    /** Character id of the Gosbank Chair who set it (audit). */
    setByCharacterId?: string;
  };
}

export interface FederalSpending {
  supplyPrograms?: import("@/lib/appropriations/rules/programFunding").SupplyBudgetLine[];
  byCategory: Record<string, number>;
  stateGrants: number;
  debtInterest: number;
  total: number;
}

/** See {@link FederalBudget.fiscalConsolidation}. */
export interface FiscalConsolidationState {
  /** Cumulative multiplier on each category's law-priced spending (absent = 1). */
  categoryScale?: Record<string, number>;
  /** Consecutive fiscal years in which debt interest took over half of revenue. */
  interestSpiralYears?: number;
  /** The package enacted at the latest fiscal close that needed one. */
  lastPackage?: FiscalConsolidationRecord | null;
}

export interface FiscalConsolidationRecord {
  fiscalYear: number;
  appliedTurn: number;
  primaryBalanceGdpShare: number;
  targetPrimaryBalanceGdpShare: number;
  size: number;
  sizeGdpShare: number;
  plannedTaxShare: number;
  taxRise: number;
  spendingCut: number;
  unfunded: number;
  categoryCuts: Record<string, number>;
  taxRateTargets: Record<string, number>;
  approvalCost: number;
}

export interface FederalDebt {
  principal: number;
  interestRate: number;
  ceiling: number;
  ceilingLastRaisedYear: number;
}

/**
 * Authored starting point retained for seed and migration provenance. Runtime
 * sovereign risk is calculated from current fiscal conditions, so this record
 * is no longer used to rescale the debt-to-GDP ladder or interest rate.
 */
export interface SovereignRiskAnchor {
  debtToGdpRatio: number;
  creditRating: CreditRating;
  interestRate: number;
}

// === Sovereign default subsystem types (phase 1+) ===

export type SovereignCrisisState =
  "normal" | "warning" | "crisisPending" | "crisisResolving" | "recovering";

export type SovereignResolutionChoice = "repudiate" | "restructure" | "bailout" | "monetize";

export type ImfBoardOverrideKind = "termsModified" | "publicEndorsement" | "publicCriticism";

export interface TurnAndRealtime {
  turn: number;
  realtimeMs: number;
}

/**
 * A country's defence account: funded from the enacted defence line, drained by the standing
 * force's upkeep and by procurement.
 *
 * NOT a second charge on the treasury. `processTreasuryTurn` already deducts the whole annual
 * spending line — defence included — from `treasuryBalance` at 1/TURNS_PER_YEAR each turn, so
 * this is a sub-ledger of money the treasury has already spent. The one exception is the
 * OVERDRAFT, which is spending beyond the enacted line that no budget row has accounted for,
 * and which therefore does hit `treasuryBalance` as ordinary national debt.
 */
export interface DefenseAppropriation {
  /** Signed, absolute local currency. Negative = drawn against the overdraft. */
  balance: number;
  /** Highest turn whose accrual has been applied. Replay guard against double-crediting. */
  accruedThroughTurn: number;
  /**
   * 0..1 share of last turn's upkeep left unfunded. Drives the readiness-baseline
   * suppression in `readinessDrift.ts`. Persisted rather than recomputed by readers because
   * the conflict record projects recovery outside the turn loop and must quote the same
   * number the tick drifted to.
   */
  arrearsRatio: number;
  /**
   * Share of readiness the country's unmet materiel reserve costs (0..1). Persisted beside
   * `arrearsRatio` for the same reason: the turn drifted every formation to a baseline
   * this suppressed, and readers that project recovery outside the turn loop must quote
   * the number the tick used. Absent on budgets written before the board existed.
   */
  arsenalSuppression?: number;
  /**
   * Local currency already COMMITTED to live procurement contracts and not yet paid out.
   *
   * The uncommitted appropriation is `balance - encumbered`, and that - never the raw
   * balance - is what a new obligation must fit inside. Without it a minister could award
   * contracts with no upper bound at all: nothing checked the order against the money until
   * the delivery turn, so an order for a million lots was accepted, and the appropriation was
   * paid out to the supplier as pure profit lot by lot until it was empty.
   *
   * Absent on any budget written before encumbrance shipped, and treated as 0 there, which
   * reproduces the old arithmetic exactly for a world with no live contracts.
   */
  encumbered?: number;
  /** Idempotent holds for government tenders; transferred to contracts or released. */
  governmentTenderReservations?: Record<
    string,
    { state: "held" | "converted" | "released"; amount: number }
  >;
}

/**
 * A country's intelligence sub-ledger: funded from the enacted intelligence line,
 * drained by network upkeep and operations. `processTreasuryTurn` already deducts
 * the annual spending line from `treasuryBalance`, so this is not a second charge.
 *
 * Unlike the defence pot: no OVERDRAFT (an unfunded service simply stops operating),
 * no `arrearsRatio` (nothing is owed), no `encumbered` (operations resolve in-turn).
 *
 * Lives on the BUDGET, not the agency: `mergeCountry` purges intelligence
 * collections on reunification, but this follows `mergeNationalFisc`.
 */
export interface IntelligenceAppropriation {
  /** Absolute local currency. Never negative — there is no overdraft. */
  balance: number;
  /** Highest turn whose accrual has been applied. Replay guard against double-crediting. */
  accruedThroughTurn: number;
}

export interface DepartmentCapacityPool {
  capacityType: string;
  availableThroughput: number;
  maintenanceDemand: number;
  sourceBreakdown: {
    workforce: number;
    facilities: number;
    systems: number;
    efficiency: number;
  };
}

export interface DepartmentProgramState {
  programId: string;
  legislationTypeId: string;
  policyOptionId: string;
  status: "authorized" | "operating" | "winding_down" | "closed";
  annualDemand: number;
  periodDemand: number;
  authorityThisTurn: number;
  obligated: number;
  /** Outstanding commitments owned by this program. */
  encumbered?: number;
  outlaid: number;
  cumulativeOutlays?: number;
  arrears: number;
  fundingRatio: number;
  capacityRatio: number;
  coverageRatio: number;
  rampFactor: number;
  implementationFactor: number;
  metricEffectMultiplier?: number;
  bindingConstraint: "funding" | "capacity" | "coverage" | "ramp" | "none";
  jurisdictionMode?: JurisdictionMode;
  implementationMode?: LawImplementationMode;
  lastSettledTurn: number;
  repealTurn?: number;
}

export interface DepartmentAccount {
  departmentId: string;
  /** Compatibility field for the proof-slice account. */
  portfolioId: string;
  portfolioIds?: string[];
  accountPolicyId?: string;
  balance: number;
  encumbered: number;
  arrears?: number;
  accruedThroughTurn: number;
  annualAuthority?: number;
  operatingAuthority?: number;
  capitalAuthority?: number;
  transferAuthority?: number;
  /**
   * Cabinet-authored program shares. These influence only claims in the same
   * legal priority tier; protected arrears and commitments remain senior.
   */
  programAllocationPercents?: Record<string, number>;
  lastAllocationChangedTurn?: number;
  lastAllocationChangedBy?: string;
  capacityPools: Record<string, DepartmentCapacityPool>;
  programs: Record<string, DepartmentProgramState>;
}

/** Durable witness stored atomically with signed cash, recoverable on the next invocation. */
export interface TreasuryAccrualReceipt {
  turn: number;
  /** Direct law effects for funded programs that differ from their normal spending. */
  programMetricEffects?: { programId: string; multiplier: number }[];
  openingCash: number;
  cashDelta: number;
  currencyCode: import("@/lib/constants/currencyCodes").CurrencyCode;
  anchorRate: number | null;
  anchorRateSource?: "observed" | "authored_budget_only" | "unpriced";
  anchorRatePreset?: string;
  ledgerShadow: boolean;
  /** Frozen funding source policy for any bank claims created from this receipt. */
  treasuryCashLedgerEnabled?: boolean;
  components: {
    revenue: number;
    primarySpending: number;
    debtService: number;
    enforcement: number;
    rounding: number;
  };
  /**
   * Bank-held sovereign coupons frozen from the opening bond snapshot. The
   * treasury cash receipt reserves this amount from aggregate debt service;
   * a separate journaled transfer then delivers it to the same charter epoch.
   */
  bankCouponPlan?: Array<{
    bankId: string;
    charteredTurn: number;
    amountLocal: number;
    bondIds: string[];
  }>;
}

/** Unpaid bank-held sovereign coupon or maturity claims remain on the issuer budget. */
export interface BankSovereignClaim {
  id: string;
  kind: "coupon" | "maturity";
  bankId: string;
  charteredTurn: number;
  bondId?: string;
  /** Scheduled maturity of a bond-backed principal claim, stable across retries. */
  dueTurn?: number;
  bondIds?: string[];
  countryId: string;
  currencyCode: import("@/lib/constants/currencyCodes").CurrencyCode;
  amountLocal: number;
  /** Frozen acquisition basis; absent when any source holding basis is unknown. */
  costBasisLocal?: number;
  turn: number;
  /** Frozen ledger timestamp so a retry recreates an identical funded witness. */
  ledgerCreatedAt?: Date;
  anchorRate?: number;
  ledgerShadow?: boolean;
  /** Funding source frozen when the claim is created. */
  treasuryCashLedgerEnabled?: boolean;
}

export interface FederalBudget {
  /** Where the national laws that act on game rules stand this turn. Absent means neutral. */
  lawLevers?: import("@/lib/resetLegislation/rules/lawLevers").LawLevers & { turn: number };
  legislativeSupply?: import("@/lib/appropriations/rules").SupplyState;
  /** Receipts of court-ordered compensation recoveries already credited, so a resumed recovery never credits twice. */
  appliedRecoveryCredits?: Record<string, Date>;
  /** Optional all-household control with explicit settled/model basis; never relabel forecasts or player-only receipts. Wiped with the world budget. */
  householdResourceControl?: HouseholdFiscalControls;
  /** Monotonic tax-collection proof, reset with the owning world balance. */
  incomeTaxBatchReceipt?: IncomeTaxBatchReceipt | null;
  /** Income-weighted census shares; independent of the numeric tax-base vector. */
  incomeTaxShares?: IncomeShares;
  /** Cutover receipts prevent releasing an unanswered direct offer twice. */
  governmentDirectOfferWithdrawals?: Record<string, boolean>;
  treasuryAccrual?: TreasuryAccrualReceipt;
  bankSovereignClaims?: BankSovereignClaim[];
  /**
   * Legacy home of frozen, unpaid non-bank sovereign coupon plans. New claims
   * live in the `sovereignCouponClaims` collection; the funded coupon sweep
   * drains this array into it.
   */
  sovereignCouponClaims?: FundedSovereignCouponClaim[];
  /** Highest due turn frozen for each sovereign bond, including already-paid claims. */
  sovereignCouponFrozenThrough?: Record<string, number>;
  /** The :30 half tick's stamp (turn/subhour/stepFraction.ts). */
  subhourStep?: SubhourStepStamp;
  /** Full inflation step already included in the household price index. */
  inflationAppliedTurn?: number;
  /** Start-of-hour values the :30 half tick overwrote (turn/subhour/stepBase.ts). */
  subhourBase?: { inflation?: SubhourInflationBase; growth?: SubhourGrowthMetricBase };
  _id: BudgetDocumentId;
  countryId: string;
  fiscalYear: number;
  revenue: FederalRevenue;
  taxRates: FederalTaxRates;
  /**
   * Rates an enacted bill is still ramping toward, keyed by tax
   * type. `taxRates` holds what is being charged right now and remains the only
   * figure anything else reads; this is purely the destination.
   *
   * A large enacted change moves at most a point per turn (see
   * `advanceTaxRatePhaseIn` in `@/lib/budget/taxRatePhaseIn`) so a correction
   * cannot shock an economy the way the Poon Choi Act's belated five-point jump
   * did. Entries delete themselves once the target is reached, so an absent or
   * empty map means nothing is in flight.
   */
  taxRatePhaseIn?: Partial<Record<keyof FederalTaxRates, number>>;
  taxBases: FederalTaxBases;
  economicFactors: EconomicGrowthFactors;
  spending: FederalSpending;
  debt: FederalDebt;
  surplus: number;
  gdp: number; // National GDP (A1 SSOT = Σ regional state.gdp × 1M, refreshed each turn, smoothed, nominal)
  /**
   * Labour system minimum wage, expressed as a Kaitz ratio (minimum wage ÷
   * median wage), 0–1. Absent/0 = no minimum wage. Set by the admin route and
   * read by the corporation turn to floor low-pay sectors' labor cost. With
   * gameConfig.minimumWageLawStage on, an absent value means the national
   * minimum wage law in force sets the ratio each turn, and a set value (0
   * included) overrides the law (src/lib/labour/rules/minimumWageLaw.ts).
   */
  minimumWageKaitzRatio?: number;
  /**
   * v3 Phase 7b: union-law bias, -50 (strong
   * right-to-work) to +50 (strong collective-bargaining protection), 0 =
   * neutral/no law. Set by an enacted `UnionLawProvision` bill (see
   * `applyUnionLawProvision` in `src/lib/labour/unionLaws.ts`), the
   * player-legislated path. Read by `buildUnionLawBiasByCountry`
   * (`src/lib/labour/laborCost.ts`) into `LabourContext`.
   */
  unionLawBias?: number;
  /**
   * Union ban: when true, unions are outlawed in this
   * country by an enacted `UnionLawProvision` with `banAction: "ban"`. While
   * banned: NPC unionization decays toward 0 (accelerated), the union wage
   * premium is not applied, strikes can't trigger (active ones end), player
   * union actions 403, and `processUnionsTurn` skips suspended unions.
   * Cleared by a `banAction: "repeal_ban"` provision. Written by
   * `applyUnionLawProvision` (`src/lib/labour/unionLaws.ts`); read into
   * `LabourContext` via `buildUnionsBannedByCountry` (`src/lib/labour/laborCost.ts`).
   */
  unionsBanned?: boolean;
  /** Executive enforcement stance while unions are banned. Defaults to normal. */
  unionEnforcementPosture?: "tolerant" | "normal" | "crackdown";
  /** Last turn the executive changed the enforcement stance. */
  unionEnforcementPostureChangedTurn?: number;
  /** EMA-smoothed national GDP — debt-to-GDP / sovereign-default read this so
   *  year-over-year GDP swings can't trip a default threshold (design §5.4). */
  gdpSmoothed?: number;
  /**
   * Cumulative price level, 1 at world start (absent reads as 1). Compounds each
   * turn by the country's inflation rate; `state.gdp` is real output times this.
   * Written by the metric engine phase; scaled with the currency on redenomination.
   */
  priceIndex?: number;
  debtToGdpRatio: number;
  creditRating: CreditRating;
  sovereignRiskAnchor?: SovereignRiskAnchor;
  /**
   * Signed national cash position (country-local currency). Positive = surplus;
   * negative = cash hole. Cash only: `debt.principal` is the separate sovereign
   * bond ledger and is never derived from this. Always present: seeded at every
   * creation path, backfilled, and self-healed to zero by the turn engine.
   */
  treasuryBalance: number;
  sbaInterestPaid?: number;
  /** Feature-gated spendable native cash. Missing legacy value means zero when enabled. */
  treasuryCashLocal?: number;
  /** Automation levies swept into Treasury cash on the latest funded turn (local currency). */
  automationLevyReceiptsLocal?: number;
  /** Monopoly charge kept by the Treasury on the latest turn, after rivals were paid (local currency). */
  monopolyChargeReceiptsLocal?: number;
  /** Public anger at dominant companies, 0 to 100, weighted by sales on the latest turn. */
  marketPowerPressure?: number;
  /**
   * Latest single-turn real-economy universal corporate tax collections (local currency),
   * annualized and netted against GDP background proxies in `calculateFederalRevenue`.
   */
  universalTaxReceiptsLocal?: import("@/lib/budget/rules/universalTaxes").UniversalTaxReceiptsLocal;
  /**
   * Latest single-turn Bank Levy collections from active chartered private banks (local currency),
   * merged with financial-sector receipts and netted against the banking liabilities proxy.
   */
  bankLevyCharterReceiptsLocal?: import("@/lib/budget/rules/universalTaxes").UniversalTaxReceiptBucket;
  /**
   * Real money per unit of book money for this country, measured each turn
   * while `gameConfig.fiscalScaleStage` is 1 or more. See
   * budget/rules/fiscalScale.ts. Absent until the first measured turn.
   */
  fiscalScale?: import("@/lib/budget/rules/fiscalScale").FiscalScaleState;
  /** Digest of the economy-only reset whose treasury credits this budget already received. */
  economyResetDigest?: string;
  /** Applied automatic disaster crisis IDs; keeps fiscal debits replay-safe. */
  disasterFiscalReceipts?: string[];
  /**
   * Negotiated indemnity receipts already applied to this treasury.
   *
   * Each transfer writes its offer id and balance delta in one document update.
   * That keeps the two treasury legs replay-safe on standalone Mongo, where a
   * multi-document transaction is unavailable and a request can stop between them.
   */
  appliedPeaceIndemnityOfferIds?: string[];
  /** Temporary executive crisis consolidation, consumed by normal fiscal recalculation. */
  financialCrisisAusterityUntilTurn?: number;
  /** Latest ordinary appropriations restored when temporary consolidation expires. */
  financialCrisisAusterityBaseSpending?: FederalSpending;
  /**
   * Fiscal stabilizer state for AI-run countries, written at fiscal
   * close by `applyFiscalStabilizer`. `categoryScale` is read back by
   * `calculateFederalSpending` on every recompute, so a cut survives the
   * per-turn rebuild from enacted laws. Cleared at fiscal close once players
   * run the country.
   */
  fiscalConsolidation?: FiscalConsolidationState;
  /**
   * 2027 world: pension and health cost multipliers from the national age
   * structure, written each turn by the population phase and applied to the
   * pension and health lines by `calculateFederalSpending`.
   */
  agingCostPressure?: AgingCostPressure;
  /**
   * Audit stamp written by `mergeNationalFisc` when this country dissolved into
   * another and its treasury, debt and bonds were assumed by the successor. The
   * balance above is zeroed at the same moment; this records where it went.
   */
  mergedInto?: { countryId: string; turn: number };
  /**
   * Defence account (see {@link DefenseAppropriation}). Absent on unmigrated docs — read
   * through `getDefenseAppropriation`, which HEALS rather than defaulting to zero: a silent
   * empty pot would refuse every purchase for a country the migration missed, which reads to
   * a player as a broken button rather than a data gap.
   */
  defenseAppropriation?: DefenseAppropriation;
  /**
   * Intelligence account (see {@link IntelligenceAppropriation}). Absent means UNFUNDED,
   * which is the correct opening state for every country: unlike the defence pot this one is
   * never healed to a year's accrual, because nobody has voted the money.
   */
  intelligenceAppropriation?: IntelligenceAppropriation;
  /**
   * Persistent institutional accounts. Stage 1 authors only `us_health_department`.
   * They are sub-ledgers of spending already charged by `processTreasuryTurn`,
   * never a second sovereign expense.
   */
  departmentAccounts?: Record<string, DepartmentAccount>;
  /**
   * GDP at the moment this world's military prices were anchored. Unit prices are quoted
   * against `militaryPriceAnchor(gdp, this)` rather than live GDP, so a growing economy
   * outruns its own procurement costs instead of cancelling against them.
   *
   * Absent or non-positive ⇒ prices fall back to live GDP, which is exactly the pre-anchor
   * behaviour. That is the safe degradation; a zero baseline would anchor prices at zero and
   * make every unit free, which is why the migration only writes it when `gdp > 0`.
   */
  militaryPriceBaselineGdp?: number;
  currencyCode?: CurrencyCode;
  /**
   * Investor-confidence index (0–100, baseline 70). Decays toward baseline each
   * turn; nationalizations subtract. Feeds private margins, sovereign cost, and
   * new-corp founding (spec §12.4). Absent ⇒ treated as baseline.
   */
  investorConfidence?: number;
  /** Turn `investorConfidence` was last written (decay + audit). */
  investorConfidenceUpdatedAtTurn?: number;
  /**
   * State Ownership Concentration Index (SOCI, 0–100): state-owned corporate
   * revenue ÷ total national corporate revenue, recomputed each turn. Drives the
   * nationalization escalation multiplier (confidence hit, political cost, SOE
   * transition digestion). No artificial decay — falls only as the private
   * economy grows or the state privatizes. Absent ⇒ treated as 0.
   */
  stateOwnershipConcentration?: number;
  /** Turn `stateOwnershipConcentration` was last recomputed. */
  stateOwnershipConcentrationUpdatedAtTurn?: number;
  /** Last turn on which the treasury executed a voluntary early sovereign bond buyback. */
  sovereignBuybackTurn?: number;
  /** Cumulative sovereign face value retired early during `sovereignBuybackTurn`. */
  sovereignBuybackFaceThisTurn?: number;
  /**
   * Baseline spending by category, seeded from NationalBudgetSeedConfig.
   * Used as a fallback in calculateFederalSpending when no enacted spending
   * laws exist (incompletely-seeded countries like CN, BR, IE).
   */
  baselineSpendingByCategory?: Record<string, number>;
  baselineStateGrants?: number;
  /**
   * 1991 Russian transition spending outside the enacted political law book,
   * calibrated once to the World Bank general-government expenditure total.
   * Stored as a GDP share so it follows nominal output without canceling later
   * law changes. Other countries leave this field absent.
   */
  nonLawSpendingGdpShareBaseline?: number;
  /** Calibration version that wrote nonLawSpendingGdpShareBaseline (countries outside the law book). */
  nonLawSpendingCalibration?: string;
  /** Founding-world program expense scale shared by catalog quotes and seeded v2 options. */
  programCostScaleBaseline?: number;
  /**
   * Founding expense scale per national budget category. Set when a law book
   * priced on another era's anchors is refit to an authored historical
   * composition; overrides `programCostScaleBaseline` for national laws.
   */
  programCostScaleByCategoryBaseline?: Record<string, number>;
  /** Set once national program costs exclude the regional grants booked beside them. */
  programCostsExcludeGrants?: boolean;
  /**
   * Set at founding when the opening program fit has to run once more, after the
   * first turn books bond coupons and regional grants. Cleared by that refit.
   */
  openingProgramFitPending?: boolean;
  /**
   * Each tax base's share of national GDP at bootstrap. `growFederalBases` grows
   * each base by its own wage/trade/GDP rate, then pulls it a fraction of the
   * way back toward `currentGdp × thisBaseline[key]` each turn.
   *
   * Why: `wageGrowth`/`tradeGrowth` carry a structural premium over realized
   * `gdpGrowth` with no offsetting term, so unbounded compounding drifts wage
   * share of GDP far above reality. The pull-back is partial, not a hard cap:
   * sustained policy-driven growth still moves the share; only passive drift
   * is bounded.
   */
  taxBaseGdpShareBaseline?: Partial<Record<keyof FederalTaxBases, number>>;

  /**
   * `revenue.other` as a share of GDP, captured once at bootstrap — the same
   * guardrail shape as `taxBaseGdpShareBaseline` above, for the one revenue line
   * that is not a tax base.
   *
   * `other` is the non-tax receipts line: in a market economy fees and
   * dividends, in a Soviet-type economy the enterprise-surplus remittance that
   * was the bulk of the state budget. It was authored as a FROZEN ABSOLUTE
   * (`NationalBudgetSeedConfig.otherRevenue`), which silently decays as a share
   * of any economy that grows, and breaks outright when a country's GDP changes
   * discontinuously: DD absorbed West Germany on turn 550, quadrupling its GDP,
   * and its DDM 4.0B non-tax line did not move — 6.4% of the old economy, 1.5% of
   * the new one, against 11.7-12.7% for every other Warsaw Pact budget.
   *
   * Holding the SHARE rather than the amount keeps the line proportionate to the
   * economy through growth, reunification, secession and rescale alike. Absent ⇒
   * self-healed from the current `other / gdp` on first sight, so every existing
   * budget keeps exactly the ratio it already had.
   */
  otherRevenueGdpShareBaseline?: number;
  /**
   * Sovereign bond maturity profile: fractional split across maturities.
   * Keys are turn counts (48, 96, 240); values are fractions summing to 1.
   * Used by the quarterly scheduled issuance path to split deficit+rollover
   * across multiple maturities. Falls back to SOVEREIGN_RECONCILE_DISTRIBUTION
   * when absent (or, in worlds with long tenors, on the debt manager's mix).
   * 480 and 1440 appear only in worlds that opt in to long tenors.
   */
  sovereignBondProfile?: Partial<Record<48 | 96 | 240 | 480 | 1440, number>>;
  /** Turn at which the sovereignBondProfile was last changed. Used for rate-limiting. */
  sovereignBondProfileLastChangedTurn?: number;
  updatedAt: Date;

  // === Sovereign default subsystem (phase 1+) ===
  // All fields optional for backward compatibility with pre-migration documents.
  // Migration `sovereignDefaultPhase1FederalBudget.ts` backfills explicit values.

  // State machine
  sovereignCrisisState?: SovereignCrisisState;

  // Trigger tracking
  failedAuctionConsecutiveCount?: number;
  lastAuctionDemandRatio?: number;
  /**
   * Latest quarterly primary auction: placed / requested units, and the turn
   * it ran. The crisis classifier takes the lower of this and the synthetic
   * demand ratio, so a market that could not absorb the paper counts.
   */
  lastPrimaryFillRatio?: number;
  lastPrimaryAuctionTurn?: number;

  // Crisis lifecycle
  crisisFiredAt?: TurnAndRealtime | null;
  crisisChoice?: SovereignResolutionChoice | null;
  crisisChoiceAt?: TurnAndRealtime | null;
  crisisLegislativeProposalId?: ObjectId | null;
  // Turn-first deadline (resolved against `turn`; freezes on pause). `realtimeMs`
  // is kept for the wall-clock display/fallback + the legacy sparse index.
  crisisAutoActionAt?: TurnAndRealtime | null;
  crisisLegislativeDeadlineAt?: { realtimeMs: number } | null;

  // Recovery
  recoveryStartedAt?: { turn: number } | null;
  recoveryFiscalDisciplineStreak?: number;
  marketAccessLockedUntilTurn?: number | null;
  lastDefaultTurn?: number | null;
  /**
   * Sovereign-default recovery: per-turn GDP penalty fraction that the
   * recovery state machine (phase 8) will apply each turn. Set when the
   * resolution path enters recovering. Cleared on recovery exit.
   */
  recoveryGdpPenaltyPercent?: number | null;
  /**
   * Sovereign-default recovery: turns remaining in the GDP penalty window.
   * Decremented each turn by the recovery state machine (phase 8); when it
   * hits zero the penalty stops applying.
   */
  recoveryGdpPenaltyTurnsRemaining?: number | null;
  /**
   * Phase 11a — recovery credibility bonus: turn at which the post-recovery
   * coupon-rate discount expires. While currentTurn < this value, the
   * country's effective sovereign coupon rate is reduced by
   * RECOVERY_CREDIBILITY_RATE_DISCOUNT (pp). Stamped on clean exit from
   * recovery.
   */
  recoveryCredibilityBonusUntilTurn?: number | null;

  // === IMF sovereign facility (phase 1+) ===
  imfSovereignBailoutActive?: boolean;
  imfSovereignFacilityPrincipalOutstanding?: number;
  /** Latest atomically serviced sovereign IMF turn, including zero-cash accruals. */
  imfSovereignFacilityLastPaymentTurn?: number;
  imfSovereignFacilityAnnualRate?: number;
  imfSovereignFacilityAmortizationTurnsRemaining?: number;
  imfSovereignFacilityIncomeCaptureFraction?: number;
  imfSovereignFacilityImfCorporationId?: ObjectId | null;
  /**
   * Cumulative anchor-units paid into the IMF facility for the lifetime of
   * this country's bailouts. Increments each turn when a facility payment
   * lands (post-FX-conversion to anchor). Used by the /international/imf
   * page to show running totals.
   */
  imfSovereignFacilityCumulativePaidAnchor?: number;

  // === IMF Board override window (phase 1+) ===
  // Turn-first window end (resolved against `turn`; freezes on pause).
  // `realtimeMs` retained for display/fallback + the legacy sparse index.
  imfBoardOverrideWindowEndAt?: TurnAndRealtime | null;
  imfBoardOverrideAt?: TurnAndRealtime | null;
  imfBoardOverrideBy?: ObjectId | null;
  imfBoardOverrideKind?: ImfBoardOverrideKind | null;
  imfBoardOverrideRateDelta?: number | null;
  imfBoardOverrideCaptureDelta?: number | null;
  imfBoardPublicStatement?: string | null;
}

export interface FundedSovereignCouponClaim {
  id: string;
  bondId: string;
  dueTurn: number;
  countryId: string;
  currencyCode: import("@/lib/constants/currencyCodes").CurrencyCode;
  amountLocal: number;
  anchorRate: number;
  holders: Array<{
    kind: "publicFloat" | "character" | "imperial" | "corporation" | "fund" | "npp";
    id?: string;
    amountLocal: number;
    amountAnchor: number;
    currencyCode?: import("@/lib/constants/currencyCodes").CurrencyCode;
    payeeCurrencyCode?: import("@/lib/constants/currencyCodes").CurrencyCode;
    payeeLocalPerAnchor?: number;
    payeeCountryId?: string;
    payeeCurrencyFieldPresent?: boolean;
    payeeCurrencyFieldValue?: string | null;
    payeeCurrencyUsesCountryFallback?: boolean;
    personalBalancePath?: string;
    bankPropBook?: boolean;
  }>;
}
