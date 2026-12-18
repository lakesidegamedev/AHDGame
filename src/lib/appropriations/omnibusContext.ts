import type { Db } from "mongodb";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { normalizeFederalTaxRates } from "@/lib/budget/revenue";
import { DEFAULT_INCOME_POPULATION, incomeBaseShares } from "@/lib/budget/rules/incomeTaxTiers";
import {
  CARBON_REVENUE_ASSESSMENT_SHARE,
  sectorCarbonIntensity,
} from "@/lib/budget/rules/carbonIntensity";
import {
  FINANCIAL_BANK_LEVY_ASSET_MULTIPLE,
  FINANCIAL_STAMP_TURNOVER_SHARE,
  sectorDigitalTurnoverShare,
  sectorExciseTurnoverShare,
} from "@/lib/budget/rules/corporateUniversalTaxes";
import {
  UNIVERSAL_TAX_KEYS,
  UNIVERSAL_TAX_SPECS,
  isUniversalTaxKey,
  splitPersonalTaxBases,
  universalTaxDescription,
  universalTaxDisplayLabel,
  universalTaxProxyBase,
  type UniversalTaxKey,
} from "@/lib/budget/rules/universalTaxes";
import { operatingMethodId } from "@/lib/corporations/rules/methodAdoption";
import {
  OPERATING_SECTOR_TYPES,
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporationsTables";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  fxRateForSectorHostFromMap,
  loadFxRatesByCurrency,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { resolveCountryCurrencyCode, writeGovBudgetLocal } from "@/lib/currency/govBudgetFields";
import { billsCollection } from "@/lib/db/repositories/bills";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { subsidiesCollection } from "@/lib/db/repositories/subsidies";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { getEraContext } from "@/lib/era/context";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { getCatalog, isLawFileable } from "@/lib/politicalLegislation/catalog";
import { computeLawCost } from "@/lib/politicalLegislation/costEngine";
import { PRIMARY_POINTS_PER_LEVEL } from "@/lib/politicalLegislation/dynamics";
import { countryFiscalBase } from "@/lib/politicalLegislation/fiscalBase";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import { getCategoryDisplayName, getMetricDisplayName } from "@/lib/politicalMetrics/names";
import {
  isPoliticalMetricsCountry,
  type PoliticalMetricsCountryId,
} from "@/lib/politicalMetrics/types";
import {
  SUBSIDY_MARGIN_BONUS,
  annualSubsidyCostFromDailyRevenue,
  annualizeDailySectorRevenue,
} from "@/lib/subsidies/rules/subsidyCost";
import { sumRealizedRevenue } from "@/lib/turn/gdpGrowth";
import { resolveUniversalTaxesEnabled } from "./runtimeFlag";
import type { ProgramBonusSpec } from "./rules/bonuses";
import { resolveNationalBudgetProfile } from "./rules/countryBudgetProfile";
import {
  OMNIBUS_TAX_TYPES,
  isValidOmnibusTaxType,
  type OmnibusAvailableProgram,
  type OmnibusFiscalContext,
  type OmnibusRealEconomyTaxSlice,
  type OmnibusRevenueContext,
  type OmnibusStartableLevel,
  type OmnibusSubsidyContext,
  type OmnibusSubsidyOption,
  type OmnibusTaxGroup,
  type OmnibusTaxLever,
  type OmnibusTaxType,
  type PreviousOmnibusPreset,
} from "./rules/fiscalPackage";

const SECONDARY_POINTS_PER_LEVEL = 5;

const FALLBACK_TAX_LEVER_SPECS: Record<
  OmnibusTaxType,
  { label: string; minRate: number; maxRate: number; step: number }
> = {
  incomeTaxLow: { label: "Lower-Bracket Income Tax", minRate: 0, maxRate: 100, step: 1 },
  incomeTaxMiddle: { label: "Middle-Bracket Income Tax", minRate: 0, maxRate: 100, step: 1 },
  incomeTaxHigh: { label: "Top-Bracket Income Tax", minRate: 0, maxRate: 100, step: 1 },
  domesticCorporateTax: { label: "Domestic Corporate Tax", minRate: 0, maxRate: 100, step: 1 },
  foreignCorporateTax: { label: "Foreign Corporate Tax", minRate: 0, maxRate: 100, step: 1 },
  capitalGainsTaxLow: {
    label: "Lower-Bracket Capital Gains Tax",
    minRate: 0,
    maxRate: 100,
    step: 1,
  },
  capitalGainsTaxMiddle: {
    label: "Middle-Bracket Capital Gains Tax",
    minRate: 0,
    maxRate: 100,
    step: 1,
  },
  capitalGainsTaxHigh: {
    label: "Top-Bracket Capital Gains Tax",
    minRate: 0,
    maxRate: 100,
    step: 1,
  },
  payrollTax: { label: "Payroll & Social Contributions", minRate: 0, maxRate: 100, step: 0.5 },
  salesTax: { label: "Value Added / Sales Tax", minRate: 0, maxRate: 100, step: 0.5 },
  tariffs: { label: "Customs Duties & Tariffs", minRate: 0, maxRate: 100, step: 0.5 },
  exciseDuty: {
    label: UNIVERSAL_TAX_SPECS.exciseDuty.defaultLabel,
    minRate: UNIVERSAL_TAX_SPECS.exciseDuty.minRate,
    maxRate: UNIVERSAL_TAX_SPECS.exciseDuty.maxRate,
    step: UNIVERSAL_TAX_SPECS.exciseDuty.step,
  },
  carbonTax: {
    label: UNIVERSAL_TAX_SPECS.carbonTax.defaultLabel,
    minRate: UNIVERSAL_TAX_SPECS.carbonTax.minRate,
    maxRate: UNIVERSAL_TAX_SPECS.carbonTax.maxRate,
    step: UNIVERSAL_TAX_SPECS.carbonTax.step,
  },
  resourceWindfallTax: {
    label: UNIVERSAL_TAX_SPECS.resourceWindfallTax.defaultLabel,
    minRate: UNIVERSAL_TAX_SPECS.resourceWindfallTax.minRate,
    maxRate: UNIVERSAL_TAX_SPECS.resourceWindfallTax.maxRate,
    step: UNIVERSAL_TAX_SPECS.resourceWindfallTax.step,
  },
  digitalServicesTax: {
    label: UNIVERSAL_TAX_SPECS.digitalServicesTax.defaultLabel,
    minRate: UNIVERSAL_TAX_SPECS.digitalServicesTax.minRate,
    maxRate: UNIVERSAL_TAX_SPECS.digitalServicesTax.maxRate,
    step: UNIVERSAL_TAX_SPECS.digitalServicesTax.step,
  },
  stampDuty: {
    label: UNIVERSAL_TAX_SPECS.stampDuty.defaultLabel,
    minRate: UNIVERSAL_TAX_SPECS.stampDuty.minRate,
    maxRate: UNIVERSAL_TAX_SPECS.stampDuty.maxRate,
    step: UNIVERSAL_TAX_SPECS.stampDuty.step,
  },
  bankLevy: {
    label: UNIVERSAL_TAX_SPECS.bankLevy.defaultLabel,
    minRate: UNIVERSAL_TAX_SPECS.bankLevy.minRate,
    maxRate: UNIVERSAL_TAX_SPECS.bankLevy.maxRate,
    step: UNIVERSAL_TAX_SPECS.bankLevy.step,
  },
  estateTax: {
    label: UNIVERSAL_TAX_SPECS.estateTax.defaultLabel,
    minRate: UNIVERSAL_TAX_SPECS.estateTax.minRate,
    maxRate: UNIVERSAL_TAX_SPECS.estateTax.maxRate,
    step: UNIVERSAL_TAX_SPECS.estateTax.step,
  },
  wealthTax: {
    label: UNIVERSAL_TAX_SPECS.wealthTax.defaultLabel,
    minRate: UNIVERSAL_TAX_SPECS.wealthTax.minRate,
    maxRate: UNIVERSAL_TAX_SPECS.wealthTax.maxRate,
    step: UNIVERSAL_TAX_SPECS.wealthTax.step,
  },
};

function taxGroupFor(taxType: OmnibusTaxType): OmnibusTaxGroup {
  if (
    taxType === "incomeTaxLow" ||
    taxType === "incomeTaxMiddle" ||
    taxType === "incomeTaxHigh" ||
    taxType === "capitalGainsTaxLow" ||
    taxType === "capitalGainsTaxMiddle" ||
    taxType === "capitalGainsTaxHigh"
  ) {
    return "Personal Income & Capital";
  }
  if (
    taxType === "domesticCorporateTax" ||
    taxType === "foreignCorporateTax" ||
    taxType === "resourceWindfallTax" ||
    taxType === "digitalServicesTax" ||
    taxType === "bankLevy"
  ) {
    return "Corporate & Sectoral";
  }
  if (taxType === "stampDuty" || taxType === "estateTax" || taxType === "wealthTax") {
    return "Wealth, Estate & Financial";
  }
  return "Consumption, Carbon & Trade";
}

/**
 * UI-only loader for the federal omnibus console: resolves current federal tax
 * bases/levers, live subsidy cost curves (whole-economy and domestic-only),
 * unenacted catalog programs available to start, and the latest previous omnibus
 * bill as an importable preset. Kept strictly off the turn path.
 */
export async function loadOmnibusFiscalContext(
  db: Db,
  countryId: CountryId,
  enactedProgramIds: ReadonlySet<string>
): Promise<OmnibusFiscalContext | null> {
  const budgetId = getNationalBudgetId(countryId);
  const [
    budget,
    gameState,
    eraContext,
    fiscalBase,
    activeSubsidies,
    corporations,
    sectors,
    fxByCurrency,
    marketMode,
    prevEnactedBill,
    prevFiledBill,
  ] = await Promise.all([
    federalBudgetCollection(db).findOne(
      { _id: budgetId },
      {
        projection: {
          countryId: 1,
          currencyCode: 1,
          gdp: 1,
          revenue: 1,
          taxRates: 1,
          taxBases: 1,
          incomeTaxShares: 1,
          legislativeSupply: 1,
          universalTaxReceiptsLocal: 1,
          bankLevyCharterReceiptsLocal: 1,
        },
      }
    ),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentYear: 1, currentTurn: 1 } }
    ),
    getEraContext(db).catch(() => ({ year: null })),
    countryFiscalBase(db, countryId as LawCountryId).catch(() => null),
    subsidiesCollection(db)
      .find(
        { countryId, scope: "national", active: true },
        {
          projection: {
            scopeType: 1,
            targetSectorType: 1,
            targetStrategyId: 1,
            domesticOnly: 1,
            intensityPercent: 1,
          },
        }
      )
      .toArray(),
    corporationsCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            countryId: 1,
            liquidCurrencyCode: 1,
            isNationalized: 1,
            countryOwnerId: 1,
            "bankCharter.status": 1,
            "bankCharter.totalDeposits": 1,
            "bankCharter.interbankBorrowings": 1,
          },
        }
      )
      .toArray(),
    corporateSectorsCollection(db)
      .find(
        { countryId },
        {
          projection: {
            corporationId: 1,
            countryId: 1,
            sectorType: 1,
            strategyId: 1,
            transitionFromStrategyId: 1,
            transitionStartTurn: 1,
            revenue: 1,
            realizedRevenue: 1,
            effectiveProfitMargin: 1,
            profitMargin: 1,
          },
        }
      )
      .toArray(),
    loadFxRatesByCurrency(db),
    getMarketSystemModeForDb(db),
    billsCollection(db).findOne(
      {
        ...officialsCountryScope(countryId),
        category: "appropriations",
        "supplyPlan.kind": "omnibus",
        status: { $in: ["signed", "veto_override"] },
      },
      {
        projection: { _id: 1, title: 1, supplyPlan: 1, proposedTurn: 1, supplyStatement: 1 },
        sort: { updatedAt: -1, proposedAt: -1 },
      }
    ),
    billsCollection(db).findOne(
      {
        ...officialsCountryScope(countryId),
        category: "appropriations",
        "supplyPlan.kind": "omnibus",
        status: { $ne: "withdrawn" },
      },
      {
        projection: { _id: 1, title: 1, supplyPlan: 1, proposedTurn: 1, supplyStatement: 1 },
        sort: { proposedAt: -1 },
      }
    ),
  ]);

  if (!budget) return null;

  const currencyCode =
    resolveCountryCurrencyCode({ countryId, currencyCode: budget.currencyCode }) ?? "USD";
  const normalizedRates = normalizeFederalTaxRates(budget.taxRates);
  const gdp = typeof budget.gdp === "number" && Number.isFinite(budget.gdp) ? budget.gdp : 0;
  const incomeShares = budget.incomeTaxShares ?? incomeBaseShares(DEFAULT_INCOME_POPULATION);
  const taxBases = {
    taxableIncome: budget.taxBases?.taxableIncome ?? gdp * 0.35,
    domesticCorporateProfits: budget.taxBases?.domesticCorporateProfits ?? gdp * 0.06,
    foreignCorporateProfits: budget.taxBases?.foreignCorporateProfits ?? gdp * 0.02,
    wagesAndSalaries: budget.taxBases?.wagesAndSalaries ?? gdp * 0.31,
    importValue: budget.taxBases?.importValue ?? gdp * 0.18,
    taxableSales: budget.taxBases?.taxableSales ?? gdp * 0.55,
  };

  const currentRates: Record<OmnibusTaxType, number> = {
    incomeTaxLow: normalizedRates?.incomeTaxLow ?? normalizedRates?.incomeTax ?? 0,
    incomeTaxMiddle: normalizedRates?.incomeTaxMiddle ?? normalizedRates?.incomeTax ?? 0,
    incomeTaxHigh: normalizedRates?.incomeTaxHigh ?? normalizedRates?.incomeTax ?? 0,
    capitalGainsTaxLow:
      normalizedRates?.capitalGainsTaxLow ?? normalizedRates?.capitalGainsTax ?? 0,
    capitalGainsTaxMiddle:
      normalizedRates?.capitalGainsTaxMiddle ?? normalizedRates?.capitalGainsTax ?? 0,
    capitalGainsTaxHigh:
      normalizedRates?.capitalGainsTaxHigh ?? normalizedRates?.capitalGainsTax ?? 0,
    domesticCorporateTax: normalizedRates?.domesticCorporateTax ?? 0,
    foreignCorporateTax: normalizedRates?.foreignCorporateTax ?? 0,
    payrollTax: normalizedRates?.payrollTax ?? 0,
    salesTax: normalizedRates?.salesTax ?? 0,
    tariffs: normalizedRates?.tariffs ?? 0,
    exciseDuty: normalizedRates?.exciseDuty ?? 0,
    carbonTax: normalizedRates?.carbonTax ?? 0,
    resourceWindfallTax: normalizedRates?.resourceWindfallTax ?? 0,
    digitalServicesTax: normalizedRates?.digitalServicesTax ?? 0,
    stampDuty: normalizedRates?.stampDuty ?? 0,
    bankLevy: normalizedRates?.bankLevy ?? 0,
    estateTax: normalizedRates?.estateTax ?? 0,
    wealthTax: normalizedRates?.wealthTax ?? 0,
  };

  // Compute live real-economy slices for every universal tax so the Revenue tab
  // shows accurate real-vs-background netting even before a rate is turned above 0%.
  const plantsEnabled = marketAtLeast(marketMode, "plants");
  const currentTurn = gameState?.currentTurn ?? 1;
  const corpCountryById = new Map(corporations.map((c) => [c._id.toString(), c.countryId]));
  const corpSoeIds = new Set(
    corporations
      .filter((c) => c.isNationalized === true || Boolean(c.countryOwnerId))
      .map((c) => c._id.toString())
  );
  const corpById = new Map(corporations.map((c) => [c._id.toString(), c]));
  const countryCurrencyCode = COUNTRY_CONFIGS[countryId].currencyCode;
  const countryFxRaw = fxByCurrency.get(countryCurrencyCode) ?? 0;

  const estimatedSlices: Record<UniversalTaxKey, OmnibusRealEconomyTaxSlice> = {
    exciseDuty: {
      coveredBaseAnnual: 0,
      taxableBaseAnnual: 0,
      currentReceiptsAnnual: 0,
      payerCount: 0,
    },
    carbonTax: {
      coveredBaseAnnual: 0,
      taxableBaseAnnual: 0,
      currentReceiptsAnnual: 0,
      payerCount: 0,
      exemptEntityCount: 0,
    },
    resourceWindfallTax: {
      coveredBaseAnnual: 0,
      taxableBaseAnnual: 0,
      currentReceiptsAnnual: 0,
      payerCount: 0,
    },
    digitalServicesTax: {
      coveredBaseAnnual: 0,
      taxableBaseAnnual: 0,
      currentReceiptsAnnual: 0,
      payerCount: 0,
    },
    stampDuty: {
      coveredBaseAnnual: 0,
      taxableBaseAnnual: 0,
      currentReceiptsAnnual: 0,
      payerCount: 0,
    },
    bankLevy: {
      coveredBaseAnnual: 0,
      taxableBaseAnnual: 0,
      currentReceiptsAnnual: 0,
      payerCount: 0,
    },
    estateTax: {
      coveredBaseAnnual: 0,
      taxableBaseAnnual: 0,
      currentReceiptsAnnual: 0,
      payerCount: 0,
    },
    wealthTax: {
      coveredBaseAnnual: 0,
      taxableBaseAnnual: 0,
      currentReceiptsAnnual: 0,
      payerCount: 0,
    },
  };

  for (const corp of corporations) {
    if (corp.countryId !== countryId) continue;
    const charter = corp.bankCharter as
      { status?: string; totalDeposits?: number; interbankBorrowings?: number } | undefined;
    if (charter?.status !== "active") continue;
    const liab =
      Math.max(0, charter.totalDeposits ?? 0) + Math.max(0, charter.interbankBorrowings ?? 0);
    if (liab > 0) {
      estimatedSlices.bankLevy.coveredBaseAnnual += liab;
      estimatedSlices.bankLevy.taxableBaseAnnual += liab;
      estimatedSlices.bankLevy.payerCount += 1;
    }
  }

  for (const sector of sectors) {
    const corpId = sector.corporationId.toString();
    if (corpSoeIds.has(corpId)) continue;
    const corp = corpById.get(corpId);
    const basis = sumRealizedRevenue([sector], plantsEnabled);
    const hostSector = { countryId: sector.countryId ?? countryId };
    const hostCode = resolveSectorHostCurrencyCode(hostSector, corp);
    const hostRate = fxRateForSectorHostFromMap(hostSector, corp, fxByCurrency);
    const annualRevLocal = writeGovBudgetLocal(
      annualizeDailySectorRevenue(readCorpEconomicAnchor(basis, hostCode, hostRate)),
      countryCurrencyCode,
      countryFxRaw
    );
    if (annualRevLocal <= 0) continue;

    const methodId = operatingMethodId(sector, currentTurn);
    const exciseShare = sectorExciseTurnoverShare(sector.sectorType);
    if (exciseShare > 0) {
      estimatedSlices.exciseDuty.coveredBaseAnnual += annualRevLocal * exciseShare;
      estimatedSlices.exciseDuty.taxableBaseAnnual += annualRevLocal * exciseShare;
      estimatedSlices.exciseDuty.payerCount += 1;
    }

    const carbon = sectorCarbonIntensity(sector.sectorType, methodId);
    if (carbon.baselineFactor > 0 || carbon.factor > 0) {
      estimatedSlices.carbonTax.coveredBaseAnnual +=
        annualRevLocal * CARBON_REVENUE_ASSESSMENT_SHARE * carbon.baselineFactor;
      estimatedSlices.carbonTax.taxableBaseAnnual +=
        annualRevLocal * CARBON_REVENUE_ASSESSMENT_SHARE * carbon.factor;
      if (carbon.factor <= 0) {
        estimatedSlices.carbonTax.exemptEntityCount =
          (estimatedSlices.carbonTax.exemptEntityCount ?? 0) + 1;
      } else {
        estimatedSlices.carbonTax.payerCount += 1;
      }
    }

    if (sector.sectorType === "extraction" || sector.sectorType === "energy") {
      const marginPct = Math.max(
        0,
        typeof sector.effectiveProfitMargin === "number"
          ? sector.effectiveProfitMargin
          : typeof sector.profitMargin === "number"
            ? sector.profitMargin
            : 12
      );
      const estProfit = annualRevLocal * (marginPct / 100);
      if (estProfit > 0) {
        estimatedSlices.resourceWindfallTax.coveredBaseAnnual += estProfit;
        estimatedSlices.resourceWindfallTax.taxableBaseAnnual += estProfit;
        estimatedSlices.resourceWindfallTax.payerCount += 1;
      }
    }

    const digitalShare = sectorDigitalTurnoverShare(sector.sectorType, methodId);
    if (digitalShare > 0) {
      estimatedSlices.digitalServicesTax.coveredBaseAnnual += annualRevLocal * digitalShare;
      estimatedSlices.digitalServicesTax.taxableBaseAnnual += annualRevLocal * digitalShare;
      estimatedSlices.digitalServicesTax.payerCount += 1;
    }

    if (sector.sectorType === "financial") {
      estimatedSlices.stampDuty.coveredBaseAnnual +=
        annualRevLocal * FINANCIAL_STAMP_TURNOVER_SHARE;
      estimatedSlices.stampDuty.taxableBaseAnnual +=
        annualRevLocal * FINANCIAL_STAMP_TURNOVER_SHARE;
      estimatedSlices.stampDuty.payerCount += 1;

      estimatedSlices.bankLevy.coveredBaseAnnual +=
        annualRevLocal * FINANCIAL_BANK_LEVY_ASSET_MULTIPLE;
      estimatedSlices.bankLevy.taxableBaseAnnual +=
        annualRevLocal * FINANCIAL_BANK_LEVY_ASSET_MULTIPLE;
      estimatedSlices.bankLevy.payerCount += 1;
    }
  }

  // Prefer live persisted turn buckets when a universal tax is already active.
  const universalRealSlices: Partial<Record<UniversalTaxKey, OmnibusRealEconomyTaxSlice>> = {};
  for (const key of UNIVERSAL_TAX_KEYS) {
    const persisted = budget.universalTaxReceiptsLocal?.[key];
    const charter = key === "bankLevy" ? budget.bankLevyCharterReceiptsLocal : undefined;
    const hasPersisted =
      (persisted && (persisted.coveredBaseLocal > 0 || persisted.receiptsLocal > 0)) ||
      (charter && (charter.coveredBaseLocal > 0 || charter.receiptsLocal > 0));
    if (hasPersisted) {
      universalRealSlices[key] = {
        coveredBaseAnnual:
          ((persisted?.coveredBaseLocal ?? 0) + (charter?.coveredBaseLocal ?? 0)) * TURNS_PER_YEAR,
        taxableBaseAnnual:
          ((persisted?.taxableBaseLocal ?? 0) + (charter?.taxableBaseLocal ?? 0)) * TURNS_PER_YEAR,
        currentReceiptsAnnual:
          ((persisted?.receiptsLocal ?? 0) + (charter?.receiptsLocal ?? 0)) * TURNS_PER_YEAR,
        payerCount: (persisted?.payerCount ?? 0) + (charter?.payerCount ?? 0),
        ...(key === "carbonTax"
          ? { exemptEntityCount: estimatedSlices.carbonTax.exemptEntityCount }
          : {}),
      };
    } else {
      universalRealSlices[key] = estimatedSlices[key];
    }
  }

  const catalog = getCatalog(countryId);
  const federalTaxLaws = catalog.filter(
    (law) => law.kind === "tax" && law.taxPolicy?.scope === "federal"
  );

  const universalTaxesActive = await resolveUniversalTaxesEnabled(db);
  const personalSplit = splitPersonalTaxBases(taxBases.taxableIncome, incomeShares);

  const baseForTax = (taxType: OmnibusTaxType): number => {
    switch (taxType) {
      case "incomeTaxLow":
        return universalTaxesActive
          ? personalSplit.ordinaryLow
          : taxBases.taxableIncome * incomeShares.low;
      case "incomeTaxMiddle":
        return universalTaxesActive
          ? personalSplit.ordinaryMiddle
          : taxBases.taxableIncome * incomeShares.middle;
      case "incomeTaxHigh":
        return universalTaxesActive
          ? personalSplit.ordinaryHigh
          : taxBases.taxableIncome * incomeShares.high;
      case "capitalGainsTaxLow":
        return universalTaxesActive ? personalSplit.capitalGainsLow : 0;
      case "capitalGainsTaxMiddle":
        return universalTaxesActive ? personalSplit.capitalGainsMiddle : 0;
      case "capitalGainsTaxHigh":
        return universalTaxesActive ? personalSplit.capitalGainsHigh : 0;
      case "domesticCorporateTax":
        return taxBases.domesticCorporateProfits;
      case "foreignCorporateTax":
        return taxBases.foreignCorporateProfits;
      case "payrollTax":
        return taxBases.wagesAndSalaries;
      case "salesTax":
        return taxBases.taxableSales;
      case "tariffs":
        return taxBases.importValue;
      default:
        if (!isUniversalTaxKey(taxType)) return 0;
        if (!universalTaxesActive) {
          if (taxType === "stampDuty") return gdp * 0.02;
          if (taxType === "exciseDuty") return gdp * 0.015;
          return 0;
        }
        return universalTaxProxyBase(taxType, gdp, countryId, currentRates[taxType]);
    }
  };

  const buildLever = (
    taxType: OmnibusTaxType,
    label: string,
    minRate: number,
    maxRate: number,
    step: number
  ): OmnibusTaxLever => {
    const currentRate = currentRates[taxType];
    const baseAmount = baseForTax(taxType);
    const univKey = isUniversalTaxKey(taxType) ? taxType : null;
    const isTieredCapitalGains =
      taxType === "capitalGainsTaxLow" ||
      taxType === "capitalGainsTaxMiddle" ||
      taxType === "capitalGainsTaxHigh";
    const spec = univKey ? UNIVERSAL_TAX_SPECS[univKey] : null;
    const slice = universalTaxesActive && univKey ? universalRealSlices[univKey] : undefined;
    const realEconomyBase = slice?.taxableBaseAnnual ?? 0;
    const backgroundEconomyBase =
      universalTaxesActive && univKey
        ? Math.max(0, baseAmount - (slice?.coveredBaseAnnual ?? 0))
        : undefined;
    const affectsBudgetReceipts = isTieredCapitalGains ? universalTaxesActive : true;
    return {
      taxType,
      label,
      group: taxGroupFor(taxType),
      currentRate,
      minRate,
      maxRate: Math.max(maxRate, Math.ceil(currentRate), taxType === "payrollTax" ? 30 : 0),
      step,
      baseAmount,
      currentRevenue: affectsBudgetReceipts ? baseAmount * (currentRate / 100) : 0,
      affectsBudgetReceipts,
      ...(universalTaxesActive && spec?.pullsFromRealEconomy ? { pullsFromRealEconomy: true } : {}),
      ...(universalTaxesActive && univKey ? { realEconomyBase, backgroundEconomyBase } : {}),
      ...(universalTaxesActive && slice?.exemptEntityCount
        ? { exemptEntityCount: slice.exemptEntityCount }
        : {}),
      ...(universalTaxesActive && univKey
        ? { note: universalTaxDescription(univKey) }
        : isTieredCapitalGains
          ? {
              note: universalTaxesActive
                ? "Applies to player stock sales, capital dividends, and national realized gains."
                : "Applies to player stock sales and capital dividends. National realized gains require the universal tax suite.",
            }
          : {}),
    };
  };

  const levers: OmnibusTaxLever[] = federalTaxLaws
    .filter((law) => law.taxPolicy && isValidOmnibusTaxType(law.taxPolicy.taxType))
    .filter((law) => {
      const taxType = law.taxPolicy!.taxType as OmnibusTaxType;
      return (
        universalTaxesActive ||
        !isUniversalTaxKey(taxType) ||
        taxType === "stampDuty" ||
        taxType === "exciseDuty"
      );
    })
    .map((law) => {
      const tp = law.taxPolicy!;
      const taxType = tp.taxType as OmnibusTaxType;
      return buildLever(taxType, law.title, tp.minRate, tp.maxRate, tp.step);
    });

  // Synthesize core tax levers for every nation, and universal tax suite levers
  // whenever the universal tax suite gate is enabled.
  const coveredTypes = new Set(levers.map((lever) => lever.taxType));
  for (const taxType of OMNIBUS_TAX_TYPES) {
    if (coveredTypes.has(taxType)) continue;
    if (!universalTaxesActive && isUniversalTaxKey(taxType)) continue;
    const spec = FALLBACK_TAX_LEVER_SPECS[taxType];
    const label = isUniversalTaxKey(taxType)
      ? universalTaxDisplayLabel(countryId, taxType)
      : spec.label;
    levers.push(buildLever(taxType, label, spec.minRate, spec.maxRate, spec.step));
  }

  const countrySpecificTaxes =
    (budget.revenue?.solidaritySurcharge ?? 0) +
    (budget.revenue?.landValueAddedTax ?? 0) +
    (budget.revenue?.urbanMaintenanceTax ?? 0) +
    (budget.revenue?.universalSocialCharge ?? 0) +
    (budget.revenue?.propertyTax ?? 0);

  const revenue: OmnibusRevenueContext = {
    gdp,
    eraYear: eraContext.year,
    countryId,
    currencyCode,
    universalTaxesEnabled: universalTaxesActive,
    incomeTaxShares: incomeShares,
    taxBases,
    universalRealSlices,
    currentRates,
    levers,
    nonTaxReceipts: {
      lawRevenue: budget.revenue?.lawRevenue ?? 0,
      ...(countrySpecificTaxes > 0 ? { countrySpecificTaxes } : {}),
      healthcareIncome: budget.revenue?.healthcareIncome ?? 0,
      other: budget.revenue?.other ?? 0,
    },
    currentTotalRevenue: budget.revenue?.total ?? 0,
  };

  // Compute live subsidy cost curves from active operating sectors in this country.

  const sectorRevAll = new Map<OperatingSectorType, { rev: number; count: number }>();
  const sectorRevDomestic = new Map<OperatingSectorType, { rev: number; count: number }>();
  let totalAllRev = 0;
  let totalDomRev = 0;
  let totalAllCount = 0;
  let totalDomCount = 0;

  for (const sector of sectors) {
    const corpId = sector.corporationId.toString();
    const corp = corpById.get(corpId);
    const basis = sumRealizedRevenue([sector], plantsEnabled);
    const hostSector = { countryId: sector.countryId ?? countryId };
    const hostCode = resolveSectorHostCurrencyCode(hostSector, corp);
    const hostRate = fxRateForSectorHostFromMap(hostSector, corp, fxByCurrency);
    const anchorRev = readCorpEconomicAnchor(basis, hostCode, hostRate);
    const localAnnualAt100 = writeGovBudgetLocal(
      annualSubsidyCostFromDailyRevenue(anchorRev, 100),
      countryCurrencyCode,
      countryFxRaw
    );
    const isDomestic = corpCountryById.get(corpId) === countryId;

    totalAllRev += localAnnualAt100;
    totalAllCount++;
    const prevAll = sectorRevAll.get(sector.sectorType) ?? { rev: 0, count: 0 };
    sectorRevAll.set(sector.sectorType, {
      rev: prevAll.rev + localAnnualAt100,
      count: prevAll.count + 1,
    });

    if (isDomestic) {
      totalDomRev += localAnnualAt100;
      totalDomCount++;
      const prevDom = sectorRevDomestic.get(sector.sectorType) ?? { rev: 0, count: 0 };
      sectorRevDomestic.set(sector.sectorType, {
        rev: prevDom.rev + localAnnualAt100,
        count: prevDom.count + 1,
      });
    }
  }

  const activeEconSub = activeSubsidies.find(
    (s) => s.scopeType === "economy_wide" && !s.targetStrategyId
  );
  const activeSectorSub = new Map(
    activeSubsidies
      .filter((s) => s.scopeType === "sector" && s.targetSectorType && !s.targetStrategyId)
      .map((s) => [s.targetSectorType!, s])
  );

  const economyWide: OmnibusSubsidyOption = {
    scopeType: "economy_wide",
    label: "Blanket economy subsidy",
    currentActive: Boolean(activeEconSub),
    currentDomesticOnly: activeEconSub?.domesticOnly ?? false,
    currentPercent: activeEconSub ? (activeEconSub.intensityPercent ?? 100) : 0,
    annualCostAt100All: totalAllRev,
    annualCostAt100Domestic: totalDomRev,
    qualifyingSectorsAll: totalAllCount,
    qualifyingSectorsDomestic: totalDomCount,
  };

  const sectorOptions: OmnibusSubsidyOption[] = OPERATING_SECTOR_TYPES.map((sectorType) => {
    const active = activeSectorSub.get(sectorType);
    const allStats = sectorRevAll.get(sectorType) ?? { rev: 0, count: 0 };
    const domStats = sectorRevDomestic.get(sectorType) ?? { rev: 0, count: 0 };
    return {
      scopeType: "sector",
      targetSectorType: sectorType,
      label: OPERATING_SECTOR_TYPE_LABELS[sectorType],
      currentActive: Boolean(active),
      currentDomesticOnly: active?.domesticOnly ?? false,
      currentPercent: active ? (active.intensityPercent ?? 100) : 0,
      annualCostAt100All: allStats.rev,
      annualCostAt100Domestic: domStats.rev,
      qualifyingSectorsAll: allStats.count,
      qualifyingSectorsDomestic: domStats.count,
    };
  });

  const currentTotalAnnualCost = [economyWide, ...sectorOptions].reduce((sum, opt) => {
    if (!opt.currentActive) return sum;
    const base = opt.currentDomesticOnly ? opt.annualCostAt100Domestic : opt.annualCostAt100All;
    return sum + (base * opt.currentPercent) / 100;
  }, 0);

  const subsidies: OmnibusSubsidyContext = {
    marginBonusAt100Pp: SUBSIDY_MARGIN_BONUS,
    currentTotalAnnualCost,
    economyWide,
    sectors: sectorOptions,
  };

  // Startable programs: unenacted national/both catalog laws fileable in the current year.
  const currentYear = gameState?.currentYear ?? 2027;
  const politicalCountry: PoliticalMetricsCountryId = isPoliticalMetricsCountry(countryId)
    ? (countryId as PoliticalMetricsCountryId)
    : (COUNTRY_CONFIGS.US.id as PoliticalMetricsCountryId);
  const availablePrograms: OmnibusAvailableProgram[] = [];
  for (const law of catalog) {
    if (law.kind === "tax" || !law.levels) continue;
    if (law.allowedScope === "regional") continue;
    if (enactedProgramIds.has(law.id)) continue;
    if (!isLawFileable(law, currentYear)) continue;
    const domain = getCategoryDisplayName(politicalCountry, law.category);
    const levels: OmnibusStartableLevel[] = [];
    for (const lvlNum of [1, 2, 3, 4] as const) {
      const def = law.levels[lvlNum];
      if (!def) continue;
      const annualCost = fiscalBase
        ? computeLawCost(def, fiscalBase, countryId as LawCountryId, null).cost
        : (def.gdpCostFraction ?? 0) * gdp;
      const bonuses: ProgramBonusSpec[] = law.targets.map((target) => ({
        metricId: target.metricId,
        metricLabel: getMetricDisplayName(politicalCountry, target.metricId),
        domain,
        kind: "politicalPoints",
        baseValue:
          law.kind === "primary"
            ? PRIMARY_POINTS_PER_LEVEL * lvlNum
            : SECONDARY_POINTS_PER_LEVEL * lvlNum * target.weight,
        unit: "pts",
        higherIsBetter: true,
        note: `${law.kind === "primary" ? "Primary" : "Secondary"} statute (Level ${lvlNum})`,
      }));
      levels.push({
        level: lvlNum,
        name: def.name,
        description: def.description,
        annualCost,
        bonuses,
      });
    }
    if (levels.length > 0) {
      availablePrograms.push({
        programId: law.id,
        title: law.title,
        domain,
        description: law.description,
        levels,
      });
    }
  }
  availablePrograms.sort(
    (a, b) => a.domain.localeCompare(b.domain) || a.title.localeCompare(b.title)
  );

  // Previous omnibus preset (prefer enacted bill, then latest filed bill, then latest grant).
  let previousOmnibus: PreviousOmnibusPreset | null = null;
  const prevDoc = prevEnactedBill ?? prevFiledBill;
  if (prevDoc?.supplyPlan) {
    previousOmnibus = {
      billId: prevDoc._id.toString(),
      title: prevDoc.title,
      fiscalYear: prevDoc.supplyStatement?.fiscalYear ?? null,
      enactedTurn: prevDoc.proposedTurn ?? prevDoc.supplyPlan.periodStart ?? null,
      plan: {
        kind: prevDoc.supplyPlan.kind,
        periodStart: prevDoc.supplyPlan.periodStart,
        durationYears: prevDoc.supplyPlan.durationYears,
        escalation: prevDoc.supplyPlan.escalation,
        lines: prevDoc.supplyPlan.lines.map((l) => ({
          programId: l.programId,
          percent: l.percent,
        })),
        ...(prevDoc.supplyPlan.taxChanges ? { taxChanges: prevDoc.supplyPlan.taxChanges } : {}),
        ...(prevDoc.supplyPlan.cancelledPrograms
          ? { cancelledPrograms: prevDoc.supplyPlan.cancelledPrograms }
          : {}),
        ...(prevDoc.supplyPlan.startedPrograms
          ? { startedPrograms: prevDoc.supplyPlan.startedPrograms }
          : {}),
        ...(prevDoc.supplyPlan.subsidyChanges
          ? { subsidyChanges: prevDoc.supplyPlan.subsidyChanges }
          : {}),
      },
    };
  } else {
    const grants = budget.legislativeSupply?.grants ?? [];
    const latestGrant = [...grants]
      .filter((g) => g.kind === "omnibus")
      .sort((a, b) => b.effectiveTurn - a.effectiveTurn)[0];
    if (latestGrant) {
      const profile = resolveNationalBudgetProfile(countryId);
      previousOmnibus = {
        billId: latestGrant.billId,
        title: `Previous ${profile.cosmetic.shortMeasureNoun} (turn ${latestGrant.periodStart})`,
        fiscalYear: null,
        enactedTurn: latestGrant.effectiveTurn,
        plan: {
          kind: latestGrant.kind,
          periodStart: latestGrant.periodStart,
          durationYears: latestGrant.durationYears,
          escalation: latestGrant.escalation,
          lines: latestGrant.lines,
          ...(latestGrant.taxChanges ? { taxChanges: latestGrant.taxChanges } : {}),
          ...(latestGrant.cancelledPrograms
            ? { cancelledPrograms: latestGrant.cancelledPrograms }
            : {}),
          ...(latestGrant.startedPrograms ? { startedPrograms: latestGrant.startedPrograms } : {}),
          ...(latestGrant.subsidyChanges ? { subsidyChanges: latestGrant.subsidyChanges } : {}),
        },
      };
    }
  }

  return {
    revenue,
    subsidies,
    availablePrograms,
    previousOmnibus,
  };
}
