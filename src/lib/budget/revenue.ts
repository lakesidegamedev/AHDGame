import { initializeIncomeTaxRates, incomeTaxRevenue } from "./rules/incomeTaxTiers";
import { DEFLATION_TAX_BASE_FLOOR_PCT, nominalTaxBaseGrowthPct } from "./rules/nominalGrowth";
import {
  nettedUniversalTaxRevenue,
  ordinaryIncomeTaxRevenue,
  tieredCapitalGainsTaxRevenue,
  universalTaxProxyBase,
} from "./rules/universalTaxes";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
/**
 * Federal / state revenue projections.
 *
 * **Currency (v0.2.6):** Every calculation in this file stays within a single country
 * and produces values in that country's currency. `taxBases` (see `budget.ts`) are
 * normalized to country currency during the corp-turn phase, and `taxRate%` is a
 * dimensionless percentage, so `taxRate × taxBase / 100` inherits country currency.
 * GDP-fallback formulas use `budget.gdp`, which is already country-local. No FX
 * conversion is performed here.
 */
import type { Db } from "mongodb";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import type {
  FederalBudget,
  StateBudget,
  FederalTaxRates,
  FederalTaxBases,
  StateTaxRates,
  StateTaxBases,
  EconomicGrowthFactors,
} from "@/lib/db/types/budget";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { State } from "@/lib/db/types/state";
import {
  calculateCountryOwnedBudgetRevenue,
  loadPlantsBudgetContext,
  type PlantsBudgetContext,
} from "./publicEnterpriseRevenue";
import { loadSupplySources } from "@/lib/appropriations/supplySources";
import { calculateFederalSpending } from "./spending";
import { loadRefugeeServiceCosts } from "@/lib/livingConflict/refugeeReception";
import { loadCapacityRepairSpending } from "@/lib/livingConflict/capacityDestruction";
import { keepLatestActiveLawPerType } from "./keepLatestActiveLawPerType";
import { countryFiscalBase } from "@/lib/politicalLegislation/fiscalBase";
import { COST_INCOME_ANCHORS } from "@/lib/politicalLegislation/costAnchors";
import { getEraContext, type EraContext } from "@/lib/era/context";
import { loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { SourcingNetworkDoc } from "@/lib/logistics/sourcingLedger";
import { getCurrentTurn } from "@/lib/currentTurn";
import { loadSovereignCouponBooks } from "@/lib/bonds/sovereignCouponBook";
import { sovereignStockAnnualService } from "@/lib/budget/rules/sovereignDebtService";
import { BACKGROUND_NATION_PRESET } from "@/lib/world/macro/rules/backgroundConstitution";
import { backgroundBudgetRefresh, loadBackgroundBudgetSources } from "./backgroundBudget";
import {
  NON_LAW_CALIBRATION_VERSION,
  calibrateNonLawSpendingShare,
  needsNonLawCalibration,
  seededSpendingEnvelope,
} from "./rules/nonLawSpending";

/**
 * Spec B revenue ceiling (flag-on only). A Laffer soft-cap: tax take above ~40%
 * of GDP is compressed (base erosion at punitive aggregate rates), so even maxing
 * every lever tops out near ~47% of GDP — below the max-everything spend, keeping
 * "max legislation" structurally unaffordable. Null year (flag off) ⇒ unchanged.
 */
const REVENUE_CAP_KNEE = 0.4;
const REVENUE_CAP_COMPRESS = 0.4;

/**
 * Per-country knee override for 1953 Stalinist command economies (BG/CS/HU/
 * PL/RO/YU, plus DD and the union republics; see `makeEasternBlocBudget1953`).
 * The 40%-of-GDP knee is calibrated for modern mixed economies; Soviet-type
 * budgets routinely ran 45-70% of national income. Their authored day-one
 * default computes to ~52% of GDP, above the generic knee, so without this
 * override the cap compresses authored defaults and turns a documented small
 * planned deficit into a large unintended one. 55% keeps every authored
 * default and reachable in-game lever uncompressed (raw revenue tops out around
 * 60% GDP) while still guarding against future levers pushing past the bloc's
 * historical range.
 */
// Union republics belong here: republican budgets ran turnover tax and
// enterprise profit deductions at all-Union rates with shares set by Moscow,
// so revenue-to-GDP sat at the top of the bloc's range by construction.
// Reunified Germany stays on the same knee: the surviving state is still
// centrally planned.
const COMMAND_ECONOMY_REVENUE_CAP_COUNTRIES = new Set([
  "BG",
  "CS",
  "DD",
  "HU",
  "PL",
  "RO",
  "YU",
  "UKR",
  "BLR",
  "BAL",
]);
const COMMAND_ECONOMY_REVENUE_CAP_KNEE = 0.55;

export function applyEraRevenueCap(
  rawTotal: number,
  gdp: number | undefined,
  eraYear: number | null,
  countryId?: string
): number {
  if (eraYear == null || !gdp || gdp <= 0) return rawTotal;
  const knee =
    countryId && COMMAND_ECONOMY_REVENUE_CAP_COUNTRIES.has(countryId.toUpperCase())
      ? COMMAND_ECONOMY_REVENUE_CAP_KNEE
      : REVENUE_CAP_KNEE;
  const share = rawTotal / gdp;
  if (share <= knee) return rawTotal;
  return (knee + (share - knee) * REVENUE_CAP_COMPRESS) * gdp;
}

import { initializeCapitalGainsTaxRates } from "./rules/capitalGainsTax";
import {
  federalBudgetCollection,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { sourcingNetworkLoadCollection } from "@/lib/db/repositories/sourcingNetworkLoad";

type LegacyFederalTaxRates = Partial<FederalTaxRates> & {
  corporateTax?: number;
};

function coerceRate(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function capitalGainsRateFields(taxRates: Partial<FederalTaxRates>) {
  const initialized = initializeCapitalGainsTaxRates({
    incomeTax: coerceRate(taxRates.incomeTax) ?? 0,
    incomeTaxLow: coerceRate(taxRates.incomeTaxLow),
    incomeTaxMiddle: coerceRate(taxRates.incomeTaxMiddle),
    incomeTaxHigh: coerceRate(taxRates.incomeTaxHigh),
    capitalGainsTaxLow: coerceRate(taxRates.capitalGainsTaxLow),
    capitalGainsTaxMiddle: coerceRate(taxRates.capitalGainsTaxMiddle),
    capitalGainsTaxHigh: coerceRate(taxRates.capitalGainsTaxHigh),
  });
  return {
    capitalGainsTaxLow: initialized.capitalGainsTaxLow,
    capitalGainsTaxMiddle: initialized.capitalGainsTaxMiddle,
    capitalGainsTaxHigh: initialized.capitalGainsTaxHigh,
  };
}

export function normalizeFederalTaxRates(
  taxRates: LegacyFederalTaxRates | null | undefined
): FederalTaxRates | null {
  if (!taxRates) return null;

  const corporateFallback = coerceRate(taxRates.corporateTax) ?? 0;

  return {
    ...capitalGainsRateFields(taxRates),
    ...initializeIncomeTaxRates({
      incomeTax: coerceRate(taxRates.incomeTax) ?? 0,
      incomeTaxLow: coerceRate(taxRates.incomeTaxLow),
      incomeTaxMiddle: coerceRate(taxRates.incomeTaxMiddle),
      incomeTaxHigh: coerceRate(taxRates.incomeTaxHigh),
    }),
    domesticCorporateTax: coerceRate(taxRates.domesticCorporateTax) ?? corporateFallback,
    foreignCorporateTax: coerceRate(taxRates.foreignCorporateTax) ?? corporateFallback,
    payrollTax: coerceRate(taxRates.payrollTax) ?? 0,
    tariffs: coerceRate(taxRates.tariffs) ?? 0,
    salesTax: coerceRate(taxRates.salesTax) ?? 0,
    // DE-only — leave undefined for non-DE countries so revenue calc returns 0
    solidaritySurcharge: coerceRate(taxRates.solidaritySurcharge),
    // CN-only — leave undefined for non-CN countries so revenue calc returns 0
    landValueAddedTax: coerceRate(taxRates.landValueAddedTax),
    urbanMaintenanceTax: coerceRate(taxRates.urbanMaintenanceTax),
    stampDuty: coerceRate(taxRates.stampDuty),
    // IE-only — leave undefined for non-IE countries so revenue calc returns 0
    universalSocialCharge: coerceRate(taxRates.universalSocialCharge),
    capitalGainsTax: coerceRate(taxRates.capitalGainsTax),
    exciseDuty: coerceRate(taxRates.exciseDuty),
    propertyTax: coerceRate(taxRates.propertyTax),
    // Universal national revenue levers (default undefined -> 0 across all 35 countries)
    carbonTax: coerceRate(taxRates.carbonTax),
    resourceWindfallTax: coerceRate(taxRates.resourceWindfallTax),
    digitalServicesTax: coerceRate(taxRates.digitalServicesTax),
    bankLevy: coerceRate(taxRates.bankLevy),
    estateTax: coerceRate(taxRates.estateTax),
    wealthTax: coerceRate(taxRates.wealthTax),
  };
}

export function normalizeStateTaxRates(
  taxRates: Partial<StateTaxRates> | null | undefined
): StateTaxRates | null {
  if (!taxRates) return null;

  return {
    ...capitalGainsRateFields(taxRates),
    ...initializeIncomeTaxRates({
      incomeTax: coerceRate(taxRates.incomeTax) ?? 0,
      incomeTaxLow: coerceRate(taxRates.incomeTaxLow),
      incomeTaxMiddle: coerceRate(taxRates.incomeTaxMiddle),
      incomeTaxHigh: coerceRate(taxRates.incomeTaxHigh),
    }),
    salesTax: coerceRate(taxRates.salesTax) ?? 0,
    domesticCorporateTax: coerceRate(taxRates.domesticCorporateTax) ?? 0,
    foreignCorporateTax: coerceRate(taxRates.foreignCorporateTax) ?? 0,
    propertyTax: coerceRate(taxRates.propertyTax) ?? 0,
    // DE-only Gewerbesteuer-Hebesatz — undefined for non-DE Länder
    tradeTax: coerceRate(taxRates.tradeTax),
  };
}

// Fallback GDP factors if tax bases aren't set
const GDP_INCOME_TAX_FACTOR = 0.35; // 35% of GDP is taxable income
// Corporate profits ≈ 8% of GDP. Anchored roughly to US FDI income share at ~2% of GDP
// (foreign corps operating here) with the remaining ~6% attributed to domestic corps.
// Consumed only when taxBases are absent from the budget doc — bootstrap only.
export const GDP_DOMESTIC_CORPORATE_FACTOR = 0.06;
export const GDP_FOREIGN_CORPORATE_FACTOR = 0.02;
const GDP_PAYROLL_FACTOR = 0.31; // 31% of GDP is wages
const GDP_SALES_FACTOR = 0.55; // 55% of GDP is consumer spending
const GDP_IMPORT_FACTOR = 0.18; // 18% of GDP is imports
const GDP_PROPERTY_FACTOR = 3.0; // Property value ~3x GDP

/**
 * Money wiring (interstate-logistics plan step 5, phase B). Loads the latest
 * `sourcingNetworkLoad` doc at or before `upToTurn` and returns its
 * `importAggregates`, keyed by buyer countryId, unconverted (anchor currency,
 * one turn's worth). Callers hoist this ONCE per turn/fiscal-year pass and
 * read per-country entries out of the returned map, matching the
 * `landedPremiumByState` hoist pattern in `buildCorporationLookups`.
 */
export async function loadLatestSourcedImportAggregates(
  db: Db,
  upToTurn: number
): Promise<Map<string, { tariffPaid: number; importValue: number }>> {
  const docs = await sourcingNetworkLoadCollection<SourcingNetworkDoc>(db)
    .find({ turn: { $lte: upToTurn } })
    .sort({ turn: -1 })
    .limit(1)
    .toArray();
  const doc = docs[0];
  const result = new Map<string, { tariffPaid: number; importValue: number }>();
  if (!doc?.importAggregates) return result;
  for (const [countryId, agg] of Object.entries(doc.importAggregates)) {
    result.set(countryId, agg);
  }
  return result;
}

export async function calculateNationalGDP(db: Db, budgetId: string = "federal"): Promise<number> {
  // A1 SSOT (design §5.4): national GDP = Σ regional `state.gdp` — the per-turn
  // grown truth (the metric engine compounds each region's level every turn).
  // `state.gdp` is stored in MILLIONS; the national figure is in full units.
  const budget = await federalBudgetCollection(db).findOne({ _id: budgetId });
  const countryId = budget?.countryId ?? (budgetId === "federal" ? "US" : budgetId);

  // Scope the query to this country up front — the previous global
  // `find({})` loaded every state across every country and filtered in JS,
  // a full-collection scan that only grows with more countries (dormant
  // today since all federalBudget docs carry taxBases so this GDP-fallback
  // path rarely fires, but a real scan when it does). NATIONAL_SCOPE_IDS
  // synthetic docs are still excluded in JS since they'd double-count.
  const states = await statesCollection(db)
    .find({ countryId: countryId as State["countryId"] })
    .toArray();
  const totalFromStates = states
    .filter((s) => !NATIONAL_SCOPE_IDS.has(s._id))
    .reduce((sum, s) => sum + (s.gdp || 0), 0);
  if (totalFromStates > 0) {
    return totalFromStates * 1_000_000;
  }

  // Fallbacks: a stale federalBudget.gdp (pre-reconciliation), then the constant.
  if (budget?.gdp && budget.gdp > 0) {
    return budget.gdp;
  }
  return 27_000_000_000_000; // $27T fallback
}

/**
 * Calculate federal revenue using stored tax bases and rates.
 * Revenue = TaxBase × TaxRate for each tax type.
 */
export async function calculateFederalRevenue(
  db: Db,
  taxRates: LegacyFederalTaxRates | null | undefined,
  budgetId: string = "federal",
  // Optional pre-fetched budget doc. Callers that already hold the doc (e.g.
  // refreshNationalBudgetRevenue's per-budget loop) pass it to skip a
  // redundant findOne — one saved round-trip per budget, which matters once
  // this runs per-country every turn across 30-50 countries. Only used when
  // its _id matches budgetId; otherwise the findOne fallback still runs.
  prefetchedBudget?: FederalBudget | null,
  // Plants-tier market context, hoisted by refreshNationalBudgetRevenue so the
  // market-mode + governor-ramp reads happen ONCE per turn rather than once per
  // country. Omitted ⇒ publicEnterpriseRevenue resolves it itself.
  plantsContext?: PlantsBudgetContext,
  // Era context and FX map, hoisted the same way. Omitted ⇒ resolved inline.
  hoistedEraContext?: EraContext,
  hoistedFxByCurrency?: ReadonlyMap<CurrencyCode, number>,
  // Money wiring (interstate-logistics plan step 5, phase B): this turn's
  // sourcing-pass import aggregate for this budget's country, anchor
  // currency, ONE TURN's worth (straight off `SourcingNetworkDoc.
  // importAggregates[countryId]` - see `loadLatestSourcedImportAggregates`).
  // Undefined ⇒ byte-identical to pre-wiring behavior (GDP-proxy tariffs
  // only). When provided, tariffs are netted against the GDP proxy so the
  // real sourced flow isn't double counted (the sourced imports are already
  // inside `bases.importValue`'s GDP estimate) - see the netting block below.
  sourcedImports?: { tariffPaidAnchor: number; importValueAnchor: number }
): Promise<FederalBudget["revenue"]> {
  const normalizedTaxRates = normalizeFederalTaxRates(taxRates) ?? {
    incomeTax: 0,
    domesticCorporateTax: 0,
    foreignCorporateTax: 0,
    payrollTax: 0,
    tariffs: 0,
    salesTax: 0,
    // IE-specific (default-zero for missing taxRates)
    universalSocialCharge: 0,
    capitalGainsTax: 0,
    exciseDuty: 0,
    propertyTax: 0,
  };

  // Get the current federal budget to read tax bases
  const federalBudget =
    prefetchedBudget && prefetchedBudget._id === budgetId
      ? prefetchedBudget
      : await federalBudgetCollection(db).findOne({ _id: budgetId });

  // Spec B revenue ceiling: non-null year (flag on) ⇒ Laffer soft-cap on the total.
  // Defensive: a mock db without a gameState collection ⇒ flag off (legacy).
  let eraYear: number | null = null;
  try {
    eraYear = (hoistedEraContext ?? (await getEraContext(db))).year;
  } catch {
    eraYear = null;
  }

  // Use stored tax bases if available, otherwise derive from GDP
  let bases: FederalTaxBases;
  if (federalBudget?.taxBases) {
    bases = federalBudget.taxBases;
  } else {
    // Fallback: derive bases from GDP
    const nationalGDP = await calculateNationalGDP(db, budgetId);
    bases = {
      taxableIncome: nationalGDP * GDP_INCOME_TAX_FACTOR,
      domesticCorporateProfits: nationalGDP * GDP_DOMESTIC_CORPORATE_FACTOR,
      foreignCorporateProfits: nationalGDP * GDP_FOREIGN_CORPORATE_FACTOR,
      wagesAndSalaries: nationalGDP * GDP_PAYROLL_FACTOR,
      importValue: nationalGDP * GDP_IMPORT_FACTOR,
      taxableSales: nationalGDP * GDP_SALES_FACTOR,
    };
  }

  // Resolved once, up front, so both the tariffs netting below and the
  // original mid-function computation (further down) use the same id.
  const netTariffCountryId = (federalBudget?.countryId ??
    (budgetId in COUNTRY_CONFIGS ? (budgetId as CountryId) : COUNTRY_CONFIGS.US.id)) as CountryId;

  // Calculate revenue from bases × rates.
  // Capital Gains Tax: when flat legacy `taxRates.capitalGainsTax` is set (IE),
  // preserve its calibrated 3%-of-GDP formula. Otherwise, when tiered
  // `capitalGainsTaxLow/Middle/High` are present on the budget or input, split
  // each personal-income bracket budget-neutrally into ordinary income +
  // realized capital gains so day-1 totals match legacy calibration to the cent
  // while moving any capital-gains slider changes real national receipts.
  const universalTaxesEnabled = (await resolveAppropriationsStartTurn(db)) !== null;
  const sourceTaxRates = taxRates ?? federalBudget?.taxRates;
  const hasFlatCapitalGains = normalizedTaxRates.capitalGainsTax !== undefined;
  const hasExplicitTieredCapitalGains =
    universalTaxesEnabled &&
    !hasFlatCapitalGains &&
    (sourceTaxRates?.capitalGainsTaxLow !== undefined ||
      sourceTaxRates?.capitalGainsTaxMiddle !== undefined ||
      sourceTaxRates?.capitalGainsTaxHigh !== undefined);

  const incomeTax = hasExplicitTieredCapitalGains
    ? ordinaryIncomeTaxRevenue(
        bases.taxableIncome,
        normalizedTaxRates,
        federalBudget?.incomeTaxShares
      )
    : incomeTaxRevenue(bases.taxableIncome, normalizedTaxRates, federalBudget?.incomeTaxShares);
  const domesticCorporateTax =
    bases.domesticCorporateProfits * (normalizedTaxRates.domesticCorporateTax / 100);
  const foreignCorporateTax =
    bases.foreignCorporateProfits * (normalizedTaxRates.foreignCorporateTax / 100);
  const payrollTax = bases.wagesAndSalaries * (normalizedTaxRates.payrollTax / 100);
  // Money wiring (phase B): with no sourced flow (flag off or a country the
  // sourcing pass hasn't touched this turn), this is byte-identical to the
  // old GDP-proxy line. With a sourced flow, we net the proxy against the
  // real (annualized, fx-converted) sourced import value before applying the
  // rate, then add the sourcing pass's own real tariff take on top - the
  // sourced units are already inside `bases.importValue`'s GDP estimate, so
  // booking the sourced tariff revenue WITHOUT netting the base would double
  // count that slice of trade. `TURNS_PER_YEAR` annualizes the one-turn
  // sourcing aggregate up to the same annual cadence `bases.importValue`
  // already carries; the fx rate converts anchor (₳) to this country's local
  // currency, matching every other amount in this file (local = anchor ×
  // rate, the convention used by `anchorToCorpCapital`).
  let tariffs: number;
  if (sourcedImports) {
    const fxCode = COUNTRY_CONFIGS[netTariffCountryId]?.currencyCode;
    const fxRate = (fxCode && hoistedFxByCurrency?.get(fxCode)) || 1.0;
    const annualizedSourcedImportValueLocal =
      sourcedImports.importValueAnchor * TURNS_PER_YEAR * fxRate;
    const annualizedSourcedTariffRevenueLocal =
      sourcedImports.tariffPaidAnchor * TURNS_PER_YEAR * fxRate;
    const nettedProxyBase = Math.max(0, bases.importValue - annualizedSourcedImportValueLocal);
    tariffs =
      nettedProxyBase * (normalizedTaxRates.tariffs / 100) + annualizedSourcedTariffRevenueLocal;
  } else {
    tariffs = bases.importValue * (normalizedTaxRates.tariffs / 100);
  }
  const salesTax = bases.taxableSales * (normalizedTaxRates.salesTax / 100);
  const budgetCountryId = netTariffCountryId;
  const gdpLocal = federalBudget?.gdp ?? 0;

  // Real-economy universal tax buckets from the latest corporation and banking passes.
  // Annualized by TURNS_PER_YEAR and netted out of each GDP background proxy base
  // using the same zero-double-counting invariant as tariffs above.
  const universalBuckets = federalBudget?.universalTaxReceiptsLocal;
  const bankCharterBucket = federalBudget?.bankLevyCharterReceiptsLocal;
  const nettedUniversal = (
    key:
      | "exciseDuty"
      | "carbonTax"
      | "resourceWindfallTax"
      | "digitalServicesTax"
      | "stampDuty"
      | "bankLevy"
      | "estateTax"
      | "wealthTax",
    ratePct: number
  ): number => {
    if (!Number.isFinite(ratePct) || ratePct <= 0) return 0;
    const corpBucket = universalBuckets?.[key];
    const charterReceipts = key === "bankLevy" ? (bankCharterBucket?.receiptsLocal ?? 0) : 0;
    const charterCovered = key === "bankLevy" ? (bankCharterBucket?.coveredBaseLocal ?? 0) : 0;
    const annualizedRealReceiptsLocal =
      ((corpBucket?.receiptsLocal ?? 0) + charterReceipts) * TURNS_PER_YEAR;
    const annualizedCoveredBaseLocal =
      ((corpBucket?.coveredBaseLocal ?? 0) + charterCovered) * TURNS_PER_YEAR;
    return nettedUniversalTaxRevenue({
      proxyBaseLocal: universalTaxProxyBase(key, gdpLocal, budgetCountryId, ratePct),
      ratePct,
      annualizedRealReceiptsLocal,
      annualizedCoveredBaseLocal,
    }).totalReceiptsLocal;
  };

  // Capital Gains Tax: IE flat rate uses 3%-of-GDP proxy; all other nations use
  // the budget-neutral tiered realized-gains carve-out from personal taxable income.
  const capitalGainsTax = hasFlatCapitalGains
    ? gdpLocal * 0.03 * ((normalizedTaxRates.capitalGainsTax ?? 0) / 100)
    : hasExplicitTieredCapitalGains
      ? tieredCapitalGainsTaxRevenue(
          bases.taxableIncome,
          normalizedTaxRates,
          federalBudget?.incomeTaxShares
        )
      : 0;
  // DE Solidaritätszuschlag — surcharge on personal income + capital gains tax owed.
  // When tiered CG rates equal income rates, (incomeTax + capitalGainsTax) equals
  // legacy incomeTax identically. Non-DE: rate undefined -> 0.
  const solidaritySurcharge =
    (incomeTax + (hasExplicitTieredCapitalGains ? capitalGainsTax : 0)) *
    ((normalizedTaxRates.solidaritySurcharge ?? 0) / 100);
  // CN LVAT (土地增值税) — applied to a real-estate-sector proxy
  // (5% of domestic corporate profits, as a v1 approximation for real-estate-firm profits).
  // Non-CN: rate undefined → 0.
  const lvatBase = bases.domesticCorporateProfits * 0.05;
  const landValueAddedTax = lvatBase * ((normalizedTaxRates.landValueAddedTax ?? 0) / 100);
  // CN UMCT (城市维护建设税) — surcharge on VAT (salesTax) receipts. Non-CN: rate undefined → 0.
  const urbanMaintenanceTax = salesTax * ((normalizedTaxRates.urbanMaintenanceTax ?? 0) / 100);
  // Universal Stamp Duty / Financial Transaction Tax (CN keeps calibrated 2%-of-GDP base).
  const stampDuty = universalTaxesEnabled
    ? nettedUniversal("stampDuty", normalizedTaxRates.stampDuty ?? 0)
    : gdpLocal * 0.02 * ((normalizedTaxRates.stampDuty ?? 0) / 100);
  // IE Universal Social Charge — separate levy on gross wages above thresholds.
  // Non-IE: rate undefined → 0.
  const universalSocialCharge =
    bases.wagesAndSalaries * ((normalizedTaxRates.universalSocialCharge ?? 0) / 100);
  // Universal Excise Tax (IE legacy multiplier > 30 keeps calibrated 1.5%-of-GDP base).
  const exciseDuty = universalTaxesEnabled
    ? nettedUniversal("exciseDuty", normalizedTaxRates.exciseDuty ?? 0)
    : gdpLocal * 0.015 * ((normalizedTaxRates.exciseDuty ?? 0) / 100);
  // Production-method-aware Carbon Tax, Resource Windfall, Digital Services, Bank Levy, Estate, Wealth.
  const carbonTax = universalTaxesEnabled
    ? nettedUniversal("carbonTax", normalizedTaxRates.carbonTax ?? 0)
    : 0;
  const resourceWindfallTax = universalTaxesEnabled
    ? nettedUniversal("resourceWindfallTax", normalizedTaxRates.resourceWindfallTax ?? 0)
    : 0;
  const digitalServicesTax = universalTaxesEnabled
    ? nettedUniversal("digitalServicesTax", normalizedTaxRates.digitalServicesTax ?? 0)
    : 0;
  const bankLevy = universalTaxesEnabled
    ? nettedUniversal("bankLevy", normalizedTaxRates.bankLevy ?? 0)
    : 0;
  const estateTax = universalTaxesEnabled
    ? nettedUniversal("estateTax", normalizedTaxRates.estateTax ?? 0)
    : 0;
  const wealthTax = universalTaxesEnabled
    ? nettedUniversal("wealthTax", normalizedTaxRates.wealthTax ?? 0)
    : 0;
  // IE Local Property Tax (LPT) — Revenue Commissioners-administered annual
  // charge. Computed against a band-averaged residential property base
  // calibrated at 0.5× GDP, so the 0.18% statutory mid-band rate yields
  // ~€500M/year (≈ real Ireland LPT receipts) on a ~€520B 2024 GDP.
  // Non-IE federal budgets: rate undefined → 0. State-level property tax is
  // handled separately in calculateStateRevenue against propertyValue.
  const propertyValueBaseValue = gdpLocal * 0.5;
  const propertyTax = propertyValueBaseValue * ((normalizedTaxRates.propertyTax ?? 0) / 100);
  const publicEnterpriseRevenue = await calculateCountryOwnedBudgetRevenue(
    db,
    budgetCountryId,
    plantsContext,
    hoistedFxByCurrency
  );
  const healthcareIncome =
    publicEnterpriseRevenue.healthcareIncome ?? federalBudget?.revenue?.healthcareIncome ?? 0;
  // `??` (not `||`): a legitimately-zero persisted `other` must never snap to the
  // modern-US 200B constant — on a 1953-era budget that would be ~14× GDP
  // (spec §5.1 fallback guard). The constant remains only for legacy budgets
  // whose revenue.other was never persisted at all.
  const persistedOther = federalBudget?.revenue?.other ?? 200000000000;
  // Non-tax receipts track the SIZE OF THE ECONOMY, not a frozen figure authored
  // once at seed time. `otherRevenueGdpShareBaseline` holds the share; absent, it
  // self-heals from the persisted amount so an untouched budget is byte-identical
  // (see the field doc on FederalBudget). Without this the line decays as a share
  // of any growing economy and breaks on a discontinuous GDP change.
  const otherShare = federalBudget?.otherRevenueGdpShareBaseline;
  const budgetGdp = federalBudget?.gdp;
  const other =
    typeof otherShare === "number" &&
    Number.isFinite(otherShare) &&
    otherShare > 0 &&
    typeof budgetGdp === "number" &&
    Number.isFinite(budgetGdp) &&
    budgetGdp > 0
      ? otherShare * budgetGdp
      : persistedOther;
  const otherWithPublicEnterprise = other + (publicEnterpriseRevenue.other ?? 0);

  // Sum revenue over unrepealed national enacted laws, recomputed from scratch
  // on every call through the same engine and regional-rollup base the cost
  // side uses, so a law's revenue and cost cannot be priced off different
  // economies. Recomputing also prevents syncs/heals from compounding. Never
  // folded into `other`: these are tax-like legislated extractions and face the
  // same base-erosion cap as ordinary tax receipts. Persisted `other` and
  // public-enterprise income stay outside that cap. Laws with no `costModelV2`
  // are legacy and keep their persisted value.
  const lawRevenueDocs = await enactedLawsCollection(db)
    .find(
      {
        scope: "national",
        countryId: budgetCountryId,
        repealedAt: { $exists: false },
        $or: [{ annualRevenueV2: { $gt: 0 } }, { "costModelV2.gdpRevenueFraction": { $gt: 0 } }],
      },
      // `enactedAt` and `stateId` are projected because
      // `keepLatestActiveLawPerType` keys on the id pair and breaks ties on the
      // date. Without them every row compares `undefined > undefined` (false) and
      // the dedupe keeps whichever row Mongo happened to return first.
      {
        projection: {
          annualRevenueV2: 1,
          costModelV2: 1,
          legislationTypeId: 1,
          stateId: 1,
          enactedAt: 1,
        },
      }
    )
    .toArray();
  // Same gate the spending side applies before building its v2 base: a country
  // outside COST_INCOME_ANCHORS has no v2 catalogue, so there is no live base to
  // reprice against and the persisted figures stand.
  const lawRevenueBase =
    budgetCountryId in COST_INCOME_ANCHORS && lawRevenueDocs.some((law) => law.costModelV2)
      ? await countryFiscalBase(db, budgetCountryId)
      : undefined;
  const lawRevenue = keepLatestActiveLawPerType(lawRevenueDocs).reduce((sum, law) => {
    const fraction = law.costModelV2?.gdpRevenueFraction;
    if (lawRevenueBase && fraction != null) return sum + fraction * lawRevenueBase.gdp;
    return sum + (law.annualRevenueV2 ?? 0);
  }, 0);

  const taxLikeRevenue =
    incomeTax +
    domesticCorporateTax +
    foreignCorporateTax +
    payrollTax +
    tariffs +
    salesTax +
    solidaritySurcharge +
    landValueAddedTax +
    urbanMaintenanceTax +
    stampDuty +
    universalSocialCharge +
    capitalGainsTax +
    exciseDuty +
    carbonTax +
    resourceWindfallTax +
    digitalServicesTax +
    bankLevy +
    estateTax +
    wealthTax +
    propertyTax +
    lawRevenue;
  const taxLikeRevenueAfterCap = applyEraRevenueCap(
    taxLikeRevenue,
    federalBudget?.gdp,
    eraYear,
    budgetCountryId
  );
  const revenueCapReduction = taxLikeRevenue - taxLikeRevenueAfterCap;

  return {
    incomeTax,
    domesticCorporateTax,
    foreignCorporateTax,
    payrollTax,
    tariffs,
    salesTax,
    solidaritySurcharge,
    landValueAddedTax,
    urbanMaintenanceTax,
    stampDuty,
    universalSocialCharge,
    capitalGainsTax,
    exciseDuty,
    ...(carbonTax > 0 ? { carbonTax } : {}),
    ...(resourceWindfallTax > 0 ? { resourceWindfallTax } : {}),
    ...(digitalServicesTax > 0 ? { digitalServicesTax } : {}),
    ...(bankLevy > 0 ? { bankLevy } : {}),
    ...(estateTax > 0 ? { estateTax } : {}),
    ...(wealthTax > 0 ? { wealthTax } : {}),
    propertyTax,
    healthcareIncome,
    lawRevenue,
    automationLevy: (federalBudget?.automationLevyReceiptsLocal ?? 0) * TURNS_PER_YEAR,
    taxLikeRevenue,
    taxLikeRevenueAfterCap,
    revenueCapReduction,
    other: otherWithPublicEnterprise,
    total: taxLikeRevenueAfterCap + healthcareIncome + otherWithPublicEnterprise,
  };
}

export async function refreshNationalBudgetRevenue(db: Db, budgetIds?: string[]): Promise<number> {
  const budgets = await federalBudgetCollection(db)
    .find(budgetIds?.length ? { _id: { $in: budgetIds } } : {})
    .toArray();

  if (budgets.length === 0) {
    return 0;
  }

  // Each country's budget recompute is independent of every other's, and each
  // makes ~8-10 sequential DB reads (revenue bases, public-enterprise revenue,
  // enacted laws, population, regional transfers). Previously this ran fully
  // sequentially — 8 budgets × ~9 reads = ~70 serial round-trips, growing
  // linearly toward 30-50 countries. Now: compute all budgets concurrently
  // (bounded by the driver's connection pool), then commit every write in one
  // bulkWrite. The redundant per-budget findOne inside calculateFederalRevenue
  // is also skipped by passing the budget we already hold.
  const now = new Date();
  // One read each for the whole pass: the market mode / governor ramp, era
  // clock, and FX table cannot change mid-pass, and the per-country path would
  // otherwise re-read them per budget. Money wiring (phase B): same hoist -
  // one gameConfig flag check and one sourcingNetworkLoad read for the whole
  // pass, never one per country.
  const [
    plantsContext,
    eraContext,
    fxByCurrency,
    moneyWiringConfig,
    refugeeServiceCosts,
    capacityRepairSpending,
    couponBooks,
    supplySources,
  ] = await Promise.all([
    loadPlantsBudgetContext(db),
    getEraContext(db).catch(() => null),
    loadFxRatesByCurrency(db),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { interstateMoneyWiringEnabled: 1 } }
    ),
    // All countries share this projected obligation load; never one per budget.
    loadRefugeeServiceCosts(db),
    loadCapacityRepairSpending(db),
    // Debt interest on the coupons the stock carries, one read per pass.
    loadSovereignCouponBooks(db),
    loadSupplySources(db, "national"),
  ]);
  const moneyWiringEnabled = moneyWiringConfig?.interstateMoneyWiringEnabled === true;
  const sourcedImportsByCountry = moneyWiringEnabled
    ? await loadLatestSourcedImportAggregates(db, await getCurrentTurn(db))
    : new Map<string, { tariffPaid: number; importValue: number }>();
  // 2027 background countries derive their budget from their macro economy
  //. Only the 2027 preset has them, so other worlds pay no read.
  const backgroundSources =
    eraContext?.preset === BACKGROUND_NATION_PRESET ? await loadBackgroundBudgetSources(db) : null;
  const results = await Promise.all(
    budgets.map(async (stored) => {
      const budget = withNationalBudgetCountry(stored);
      const background = backgroundSources?.get(String(budget.countryId ?? budget._id));
      if (background && budget.debt) {
        const refresh = backgroundBudgetRefresh(
          budget,
          background,
          sovereignStockAnnualService({
            principal: budget.debt.principal,
            book: couponBooks.get(background.countryId) ?? null,
            marginalRate: budget.debt.interestRate,
            imfBailoutActive: budget.imfSovereignBailoutActive,
          }),
          now
        );
        if (refresh) return refresh;
      }
      // Skip budgets missing taxRates (e.g. incompletely seeded countries) —
      // one bad document must not crash the entire corporation turn phase.
      if (!budget.taxRates) return null;
      const countryId = budget.countryId ?? budget._id;
      const sourcedAgg = sourcedImportsByCountry.get(countryId);
      const revenue = await calculateFederalRevenue(
        db,
        budget.taxRates,
        budget._id,
        budget,
        plantsContext,
        eraContext ?? undefined,
        fxByCurrency,
        sourcedAgg
          ? { tariffPaidAnchor: sourcedAgg.tariffPaid, importValueAnchor: sourcedAgg.importValue }
          : undefined
      );
      // Recalculate spending to include current enacted laws and debt interest
      const debtService = sovereignStockAnnualService({
        principal: budget.debt.principal,
        book: couponBooks.get(String(countryId)) ?? null,
        marginalRate: budget.debt.interestRate,
        imfBailoutActive: budget.imfSovereignBailoutActive,
      });
      // A recalibration measures the law book alone, without any earlier residual.
      const recalibrate = needsNonLawCalibration(budget, countryId);
      let spending = await calculateFederalSpending(
        db,
        recalibrate
          ? { ...budget, revenue, nonLawSpendingGdpShareBaseline: undefined }
          : { ...budget, revenue },
        debtService,
        eraContext ?? undefined,
        refugeeServiceCosts,
        capacityRepairSpending,
        supplySources
      );
      // First exposure for a country whose seed law book prices only part of
      // its government: fix the missing envelope as a share of GDP, once.
      const calibratedShare = recalibrate
        ? calibrateNonLawSpendingShare({
            gdp: budget.gdp,
            baselineTotal: seededSpendingEnvelope(budget),
            lawTotal:
              Object.values(spending.byCategory ?? {}).reduce(
                (a, v) => a + (Number.isFinite(v) ? v : 0),
                0
              ) + (spending.stateGrants ?? 0),
            annualRevenue: revenue.total,
            annualDebtService: spending.debtInterest ?? 0,
          })
        : undefined;
      if (calibratedShare !== undefined && calibratedShare > 0) {
        spending = await calculateFederalSpending(
          db,
          { ...budget, revenue, nonLawSpendingGdpShareBaseline: calibratedShare },
          debtService,
          eraContext ?? undefined,
          refugeeServiceCosts,
          capacityRepairSpending,
          supplySources
        );
      }
      const surplus = revenue.total - spending.total;
      return {
        updateOne: {
          filter: { _id: budget._id },
          update: {
            $set: {
              revenue,
              spending,
              surplus,
              updatedAt: now,
              ...(calibratedShare !== undefined
                ? {
                    nonLawSpendingGdpShareBaseline: calibratedShare,
                    nonLawSpendingCalibration: NON_LAW_CALIBRATION_VERSION,
                  }
                : {}),
            },
          },
        },
      };
    })
  );

  const ops = results.filter((op): op is NonNullable<typeof op> => op !== null);
  if (ops.length === 0) return 0;

  await federalBudgetCollection(db).bulkWrite(ops);
  return ops.length;
}

/**
 * Calculate state revenue using stored tax bases and rates.
 */
export async function calculateStateRevenue(
  db: Db,
  stateId: string,
  countryId: CountryId,
  taxRates: Partial<StateTaxRates> | null | undefined,
  federalGrants: number
): Promise<StateBudget["revenue"]> {
  const normalizedTaxRates = normalizeStateTaxRates(taxRates) ?? {
    incomeTax: 0,
    salesTax: 0,
    domesticCorporateTax: 0,
    foreignCorporateTax: 0,
    propertyTax: 0,
  };

  // Get the current state budget to read tax bases
  const stateBudget = await stateBudgetsCollection(db).findOne({ _id: stateId, countryId });

  // Use stored tax bases if available, otherwise derive from state data
  let bases: StateTaxBases;
  if (stateBudget?.taxBases) {
    bases = stateBudget.taxBases;
  } else {
    // Fallback: derive bases from state GDP
    const state = await statesCollection(db).findOne({ _id: stateId, countryId });
    // SP5: medianIncome lives on macroMetrics. (Also fixes the legacy filter,
    // which queried a nonexistent stateId field and always fell to the default.)
    const metrics = await macroMetricsCollection<MacroMetricsDoc>(db).findOne({
      _id: stateId,
      countryId,
    });

    const population = state?.population || 1000000;
    const medianIncome = metrics?.economic?.medianIncome?.value || 50000;
    const gdpFactor = 2.5;
    const stateGDP = (population * medianIncome * gdpFactor) / 1000;

    bases = {
      taxableIncome: stateGDP * GDP_INCOME_TAX_FACTOR,
      taxableSales: stateGDP * GDP_SALES_FACTOR,
      domesticCorporateProfits: stateGDP * GDP_DOMESTIC_CORPORATE_FACTOR,
      foreignCorporateProfits: stateGDP * GDP_FOREIGN_CORPORATE_FACTOR,
      propertyValue: stateGDP * GDP_PROPERTY_FACTOR,
    };
  }

  // Calculate revenue from bases × rates
  const incomeTax = incomeTaxRevenue(
    bases.taxableIncome,
    normalizedTaxRates,
    stateBudget?.incomeTaxShares
  );
  const salesTax = bases.taxableSales * (normalizedTaxRates.salesTax / 100);
  const domesticCorporateTax =
    bases.domesticCorporateProfits * (normalizedTaxRates.domesticCorporateTax / 100);
  const foreignCorporateTax =
    bases.foreignCorporateProfits * (normalizedTaxRates.foreignCorporateTax / 100);
  const propertyTax = bases.propertyValue * (normalizedTaxRates.propertyTax / 100);
  // DE Gewerbesteuer — Hebesatz × 0.035 (Steuermesszahl) × domestic corporate base.
  // Non-DE Länder: rate undefined → 0.
  const tradeTax =
    bases.domesticCorporateProfits * 0.035 * ((normalizedTaxRates.tradeTax ?? 0) / 100);
  const other = stateBudget?.revenue?.other || 0;
  // Preserve the accumulated extraction-royalty line across the annual recompute
  // (same treatment as `other`) so contractSettlement's per-turn $inc survives
  // and stays in `total`. See StateRevenue.resourceRoyalties.
  const resourceRoyalties = stateBudget?.revenue?.resourceRoyalties || 0;

  return {
    incomeTax,
    salesTax,
    domesticCorporateTax,
    foreignCorporateTax,
    propertyTax,
    tradeTax,
    federalGrants,
    other,
    resourceRoyalties,
    total:
      incomeTax +
      salesTax +
      domesticCorporateTax +
      foreignCorporateTax +
      propertyTax +
      tradeTax +
      federalGrants +
      other +
      resourceRoyalties,
  };
}

// Capital returns premium: corporate profits grow faster than wages (r > g)
// Historically ~1-2% annually; we use 1% for game balance
const CAPITAL_RETURNS_PREMIUM = 1.0;

/**
 * Fiscal-divergence guardrail (refs #fiscal-divergence-audit — see
 * `FederalBudget.taxBaseGdpShareBaseline`). Fraction of a base's gap from its
 * baseline GDP-share target closed per YEAR (not per turn — callers scale by
 * `perYearDivisor` so the annual pull is the same regardless of cadence).
 * `wageGrowth`/`tradeGrowth` carry a structural premium over realized
 * `gdpGrowth` (metricEngine/registry/economic.ts: wageGrowth's labor-market
 * "tightness" bonus has no offsetting term; tradeGrowth's WORLD_TRADE_BASELINE
 * floor alone typically exceeds realized GDP growth), so grown-only bases
 * compound away from the economy's actual size without bound. A *partial*
 * pull-back (not a hard cap) still lets sustained real drivers — deliberate
 * wage/trade policy held up for years — move the share; it only bounds
 * passive, undirected drift. 0.08 ⇒ ~8-9yr half-life: a multi-year deliberate
 * push clearly outruns it, a one-turn wobble is barely felt.
 */
const TAX_BASE_GDP_SHARE_GRAVITY_ANNUAL = 0.08;

/**
 * Ceiling on how far a tax base's growth rate may exceed the growth of the GDP
 * it is anchored to, in percentage points per year.
 *
 * The gravity is a SPRING, and a spring can be outpulled. With pull `p`, base
 * growth `w` and GDP growth `g`, the base/target ratio has fixed point
 *
 *     x = p / ((1 + g) − (1 + w)(1 − p))
 *
 * finite only while `(1 + w)(1 − p) < (1 + g)`. Past that the denominator goes
 * negative, there is NO equilibrium, and the base diverges from GDP without
 * bound. A base that outgrows GDP can then exceed 100% of GDP and have the
 * Laffer cap silently discard the excess.
 *
 * The upstream rate wedge (wage/productivity growth, trade growth pinned at a
 * registry bound) is NOT fixed here; this makes the budget arithmetic sound
 * regardless. A base may still outgrow GDP, but only by a bounded premium,
 * which keeps the denominator positive and the equilibrium finite. At 2pp the
 * fixed point sits near 1.25x baseline, inside a defensible real-world band
 * (wages ~50% of GDP, consumption ~56%, imports ~20%) and keeps the revenue
 * cap a rare backstop rather than a standing haircut.
 *
 * The premium is measured against NOMINAL GDP growth, see `nominalGrowthCeiling`.
 *
 * Deliberately a cap on the RATE, not the level: a level clamp would snap bases
 * discontinuously, and the gravity is what closes an existing gap.
 */
export const TAX_BASE_GROWTH_PREMIUM_CAP = 2.0;

export interface TaxBaseGravityContext {
  /** Current national GDP, local currency, full units (not the states
   *  collection's millions unit) — e.g. `calculateNationalGDP`'s return, or a
   *  live Σ state.gdp the caller already has on hand. */
  currentGdp: number;
  /** Each base's target share of `currentGdp`, established once at this
   *  country's bootstrap (see `FederalBudget.taxBaseGdpShareBaseline`). A
   *  missing/non-positive key skips the pull for that base (no baseline yet
   *  — never invents one here). */
  shareBaseline: Partial<Record<keyof FederalTaxBases, number>>;
}

/** Nudge `value` a `pull` fraction of the way toward `gdp × targetShare`. A
 *  no-op when gravity is absent, GDP is unusable, or this base has no
 *  baseline share recorded yet. */
function pullTowardGdpShare(
  value: number,
  key: keyof FederalTaxBases,
  perYearDivisor: number,
  gravity: TaxBaseGravityContext | undefined
): number {
  if (!gravity || !(gravity.currentGdp > 0)) return value;
  const targetShare = gravity.shareBaseline[key];
  if (targetShare == null || !(targetShare > 0)) return value;
  const pull = TAX_BASE_GDP_SHARE_GRAVITY_ANNUAL / perYearDivisor;
  const target = gravity.currentGdp * targetShare;
  return value + (target - value) * pull;
}

/**
 * The fastest a tax base may grow: NOMINAL GDP growth plus the premium.
 *
 * Nominal, not real: `wageGrowth` includes inflation passthrough, so bases are
 * nominal, while `compoundGdpLevel` moves `state.gdp` by real `gdpGrowth` alone.
 * Capping a nominal rate against a real one would freeze the base when it must
 * move most: under hyperinflation (high inflation and nominal wage growth vs.
 * low real GDP growth) a real-only ceiling pins the tax base near zero growth.
 *
 * Deflation cannot tighten the ceiling below real growth (negative inflation
 * floors at 0), so a deflationary year does not become a base cut.
 */
function nominalGrowthCeiling(factors: EconomicGrowthFactors, allowDeflationDrag = false): number {
  return (
    nominalTaxBaseGrowthPct(factors.gdpGrowth, factors.inflationRate, {
      deflationFloorPct: allowDeflationDrag ? DEFLATION_TAX_BASE_FLOOR_PCT : 0,
    }) + TAX_BASE_GROWTH_PREMIUM_CAP
  );
}

function growFederalBases(
  bases: FederalTaxBases,
  factors: EconomicGrowthFactors,
  perYearDivisor: number,
  gravity?: TaxBaseGravityContext,
  allowDeflationDrag = false
): FederalTaxBases {
  const capped = (rate: number) =>
    Math.min(rate, nominalGrowthCeiling(factors, allowDeflationDrag));
  const g = (rate: number) => 1 + rate / 100 / perYearDivisor;
  const nominalGdpRate = allowDeflationDrag
    ? nominalTaxBaseGrowthPct(factors.gdpGrowth, factors.inflationRate, {
        deflationFloorPct: DEFLATION_TAX_BASE_FLOOR_PCT,
      })
    : factors.gdpGrowth;
  const gdpGrowthMultiplier = g(nominalGdpRate);
  const wageGrowthMultiplier = g(capped(factors.wageGrowth));
  const tradeGrowthMultiplier = g(capped(factors.tradeGrowth));
  const corporateProfitMultiplier = g(nominalGdpRate + CAPITAL_RETURNS_PREMIUM);

  const grown: FederalTaxBases = {
    // Taxable income grows with wages
    taxableIncome: bases.taxableIncome * wageGrowthMultiplier,
    // Corporate profits grow faster than GDP (capital accumulation). Domestic/foreign split
    // is a legal-jurisdiction question — both pools grow at the same rate.
    domesticCorporateProfits: bases.domesticCorporateProfits * corporateProfitMultiplier,
    foreignCorporateProfits: bases.foreignCorporateProfits * corporateProfitMultiplier,
    // Wages grow with wage growth
    wagesAndSalaries: bases.wagesAndSalaries * wageGrowthMultiplier,
    // Imports grow with trade
    importValue: bases.importValue * tradeGrowthMultiplier,
    // Consumer spending grows with GDP and wages
    taxableSales: bases.taxableSales * ((gdpGrowthMultiplier + wageGrowthMultiplier) / 2),
  };
  if (!gravity) return grown;

  return {
    taxableIncome: pullTowardGdpShare(
      grown.taxableIncome,
      "taxableIncome",
      perYearDivisor,
      gravity
    ),
    domesticCorporateProfits: pullTowardGdpShare(
      grown.domesticCorporateProfits,
      "domesticCorporateProfits",
      perYearDivisor,
      gravity
    ),
    foreignCorporateProfits: pullTowardGdpShare(
      grown.foreignCorporateProfits,
      "foreignCorporateProfits",
      perYearDivisor,
      gravity
    ),
    wagesAndSalaries: pullTowardGdpShare(
      grown.wagesAndSalaries,
      "wagesAndSalaries",
      perYearDivisor,
      gravity
    ),
    importValue: pullTowardGdpShare(grown.importValue, "importValue", perYearDivisor, gravity),
    taxableSales: pullTowardGdpShare(grown.taxableSales, "taxableSales", perYearDivisor, gravity),
  };
}

/** Full annual growth step (legacy fiscal-year form). */
export function applyGrowthToFederalBases(
  bases: FederalTaxBases,
  factors: EconomicGrowthFactors,
  gravity?: TaxBaseGravityContext,
  allowDeflationDrag = false
): FederalTaxBases {
  return growFederalBases(bases, factors, 1, gravity, allowDeflationDrag);
}

/** Single per-turn slice (the fiscalBaseGrowth phase). TURNS_PER_YEAR of these
 *  compound to ≈ one annual step. */
export function applyPerTurnGrowthToFederalBases(
  bases: FederalTaxBases,
  factors: EconomicGrowthFactors,
  gravity?: TaxBaseGravityContext,
  allowDeflationDrag = false
): FederalTaxBases {
  return growFederalBases(bases, factors, TURNS_PER_YEAR, gravity, allowDeflationDrag);
}

/**
 * Compute a fresh `taxBaseGdpShareBaseline` from a budget's current bases and
 * GDP — each base's share of GDP right now. Called once per country, the
 * first time `fiscalBaseGrowth` finds the field absent (self-heal, mirroring
 * `eraGdpPerCapitaBaseline`'s bootstrap-then-track pattern in
 * `nationalMetrics.ts`). A non-positive `currentGdp` yields an empty object
 * (no baseline recorded — the caller retries next turn).
 */
export function computeTaxBaseGdpShareBaseline(
  bases: FederalTaxBases,
  currentGdp: number
): Partial<Record<keyof FederalTaxBases, number>> {
  if (!(currentGdp > 0)) return {};
  const share: Partial<Record<keyof FederalTaxBases, number>> = {};
  for (const key of Object.keys(bases) as (keyof FederalTaxBases)[]) {
    const value = bases[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      share[key] = value / currentGdp;
    }
  }
  return share;
}

/**
 * Grow state tax bases by an economic-factor set. `perYearDivisor` as above.
 * Property values grow on the GDP+inflation blend (real-estate appreciation).
 */
function growStateBases(
  bases: StateTaxBases,
  factors: EconomicGrowthFactors,
  perYearDivisor: number
): StateTaxBases {
  // Same premium ceiling as the federal bases (see TAX_BASE_GROWTH_PREMIUM_CAP).
  // State bases have no gravity pull at all — there is no per-state equivalent of
  // `taxBaseGdpShareBaseline` — so an uncapped wage rate here diverges from
  // regional GDP with nothing whatsoever pulling back.
  const g = (rate: number) => 1 + rate / 100 / perYearDivisor;
  const gdpGrowthMultiplier = g(factors.gdpGrowth);
  const wageGrowthMultiplier = g(Math.min(factors.wageGrowth, nominalGrowthCeiling(factors)));
  const corporateProfitMultiplier = g(factors.gdpGrowth + CAPITAL_RETURNS_PREMIUM);
  const propertyGrowthMultiplier = g((factors.gdpGrowth + factors.inflationRate) / 2);

  return {
    taxableIncome: bases.taxableIncome * wageGrowthMultiplier,
    taxableSales: bases.taxableSales * ((gdpGrowthMultiplier + wageGrowthMultiplier) / 2),
    domesticCorporateProfits: bases.domesticCorporateProfits * corporateProfitMultiplier,
    foreignCorporateProfits: bases.foreignCorporateProfits * corporateProfitMultiplier,
    propertyValue: bases.propertyValue * propertyGrowthMultiplier,
  };
}

/**
 * Replace any non-finite state tax base with the GDP-derived figure the
 * revenue path already falls back to when bases are absent.
 *
 * A NaN base is ABSORBING: every growth step multiplies it, so once one
 * appears it survives every turn and spreads into `revenue`, `balance` and
 * `surplus`. Nothing throws, because NaN fails every comparison silently.
 *
 * Re-deriving from regional GDP is the same treatment an ABSENT base already
 * gets: a base that is not a number is not a measurement. Zeroing would
 * silently delete the region's revenue; keeping it would leave the region
 * permanently unbudgetable.
 *
 * `stateGdp` is the region's GDP in full units. A non-finite or non-positive
 * GDP leaves the bases untouched, since there is nothing to re-derive from.
 */
export function sanitizeStateTaxBases(
  bases: StateTaxBases,
  stateGdp: number
): { bases: StateTaxBases; repaired: (keyof StateTaxBases)[] } {
  const factors: Record<keyof StateTaxBases, number> = {
    taxableIncome: GDP_INCOME_TAX_FACTOR,
    taxableSales: GDP_SALES_FACTOR,
    domesticCorporateProfits: GDP_DOMESTIC_CORPORATE_FACTOR,
    foreignCorporateProfits: GDP_FOREIGN_CORPORATE_FACTOR,
    propertyValue: GDP_PROPERTY_FACTOR,
  };
  const repaired: (keyof StateTaxBases)[] = [];
  if (!Number.isFinite(stateGdp) || stateGdp <= 0) return { bases, repaired };
  const next = { ...bases };
  for (const key of Object.keys(factors) as (keyof StateTaxBases)[]) {
    if (!Number.isFinite(next[key])) {
      next[key] = stateGdp * factors[key];
      repaired.push(key);
    }
  }
  return { bases: repaired.length > 0 ? next : bases, repaired };
}

/** Full annual growth step (legacy fiscal-year form). */
export function applyGrowthToStateBases(
  bases: StateTaxBases,
  factors: EconomicGrowthFactors
): StateTaxBases {
  return growStateBases(bases, factors, 1);
}

/** Single per-turn slice (the fiscalBaseGrowth phase). */
export function applyPerTurnGrowthToStateBases(
  bases: StateTaxBases,
  factors: EconomicGrowthFactors
): StateTaxBases {
  return growStateBases(bases, factors, TURNS_PER_YEAR);
}
