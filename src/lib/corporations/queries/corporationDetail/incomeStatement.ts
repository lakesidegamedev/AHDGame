import { bondCouponFederalTax } from "@/lib/corporations/rules/bondCouponTax";
import { loadGroupNationalShares } from "./groupNationalShares";
import { consolidatedTaxScale } from "@/lib/corporations/rules/sectorTaxes";
import { roundStatementRows } from "@/lib/corporations/rules/balanceSheetRounding";
import { operatingMethodId } from "@/lib/corporations/rules/methodAdoption";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import type { OperatingSectorType } from "@/lib/constants/corporationsTables";
import {
  assessSectorUniversalTaxes,
  type CorporateUniversalTaxRates,
} from "@/lib/budget/rules/corporateUniversalTaxes";
import {
  resolveUniversalTaxesFromGameState,
  universalTaxesEnabled,
} from "@/lib/budget/taxSuiteFlag";
import type { CountryTax } from "./countryStatements";
import type { Db } from "mongodb";
import { applyLossCarryforward } from "@/lib/corporations/rules/lossCarryforward";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CorporateSector } from "@/lib/db/types";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { sumConstructionInProgressAnchor } from "@/lib/corporations/sectorProfitBasis";
import { settledSectorValueAnchor } from "@/lib/corporations/settledSectorValue";
import { computeSectorPortfolioBookMultiplier } from "@/lib/corporations/rules/sectorDiversificationRebalance";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { TurnReferenceData } from "@/lib/corporations/turnReferenceData";
import type { GameState } from "@/lib/db/types/gameState";
import type { SectorCurrencyRestatement } from "./currencyRestatement";
import type { SectorDetailsResult, SectorDetailRow } from "./sectorRows";
import type { PortfolioHoldings } from "./portfolioHoldings";
import {
  anchorToCorpCapital,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { employerPensionCostForTurn } from "@/lib/pensions/employerPensionCosts";
import { anchorPerTurnToFinancialDaily } from "@/lib/imf/imfFacilityFinancials";
import { getLegalStructureForCorp } from "@/lib/corporations/legalStructure";
import {
  blendedOwnerRate,
  corporateTaxMultiplierFor,
  legalStructureTaxLabel,
  passThroughOwnerTax,
  passThroughReformPhase,
  netPassThroughProfit,
  passThroughTaxMode,
} from "@/lib/corporations/rules/passThroughTax";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";
import { bankIncomeIncludingUnbookedSovereignAssets } from "@/lib/banking/rules/sovereignClaims";
import { bankBookEquity, bankNpvFromPerTurnIncome, bankValuation } from "@/lib/banking/valuation";
import {
  TURNS_PER_DAY,
  MIN_SHARE_PRICE,
  NPV_ANNUAL_DISCOUNT_RATE,
} from "@/lib/constants/corporations";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getRoundedPublicMarketCap } from "@/lib/corporations/marketQuote";
import { computeTechAssetValueAnchor } from "@/lib/corporations/techAssetValue";
import { calculateCorpStrengthProjection } from "@/lib/corporations/strengthProjection";
import {
  loadRdDevelopmentProjects,
  type RdDevelopmentFundingProject,
} from "@/lib/corporations/rdDevelopmentFunding";
import { loadStrengthUpkeepStage } from "@/lib/corporations/strengthUpkeep";

export interface SectorTaxLine {
  federalTaxPaid: number;
  stateTaxPaid: number;
  federalTaxRate: number;
  stateTaxRate: number;
  universalTaxesLocal?: {
    total: number;
    excise: number;
    carbon: number;
    resourceWindfall: number;
    digitalServices: number;
    stampDuty: number;
    bankLevy: number;
    carbonFactor: number;
    carbonTier: string;
  };
}

export interface IncomeStatementInputs {
  db: Db;
  corporation: Corporation;
  currentTurn: number;
  totals: SectorDetailsResult["totals"];
  wageBillAnchorPerTurnBySectorId: Map<string, number>;
  restatement: SectorCurrencyRestatement;
  fxByCurrency: Map<CurrencyCode, number>;
  federalBudgets: FederalBudget[];
  stateBudgetsForTax: TurnReferenceData["stateBudgetsForTax"];
  /** The stored sites behind `sectorDetails`, for what each is worth. */
  sectors?: readonly CorporateSector[];
  sectorDetails: SectorDetailRow[];
  portfolio: PortfolioHoldings;
  bankingPolicyPromise: Promise<Awaited<ReturnType<typeof loadBankingPolicy>> | null>;
  gameState: GameState | null;
  /** When true the coupon tax follows received cash, not accrued entitlement. */
  treasuryCashLedgerEnabled?: boolean;
}

export interface IncomeStatementResult {
  ceoSalary: number;
  logisticsBudget: number;
  rdBudget: number;
  pensionContributionCost: number;
  pensionTopUpCost: number;
  pensionSchemesInDeficit: number;
  operatingCosts: number;
  operatingIncome: number;
  displayFederalTax: number;
  /** Owner tax on pass-through profit collected at source (local, per day). */
  passThroughOwnerTaxLocal: number;
  /** Home federal tax on bond coupon income, included in displayFederalTax (local, per day). */
  bondCouponFederalTaxLocal: number;
  /** Itemized universal national levies (excise, carbon, windfall, digital, stamp, bank levy; local, per day). */
  universalTaxesLocal: {
    total: number;
    excise: number;
    carbon: number;
    resourceWindfall: number;
    digitalServices: number;
    stampDuty: number;
    bankLevy: number;
  };
  /** Banked tax losses that will offset future taxable profit (local). */
  taxLossCarryforwardLocal: number;
  /** Player-facing tax label for this corporation's legal form. */
  legalStructureTax: string;
  /** Pass-through reform progress 0 to 1. */
  passThroughPhase: number;
  displayStateTax: number;
  federalTaxByCountry: Record<string, number>;
  /** Tax on each country's own sectors, after the loss carryforward. */
  sectorTaxByCountry: Record<string, CountryTax>;
  perSectorTax: Map<string, SectorTaxLine>;
  corporateTax: number;
  corpTaxMultiplier: number;
  corpLegalStructure: ReturnType<typeof getLegalStructureForCorp>;
  corpCurrency: CurrencyCode | undefined;
  corpFxRate: number;
  bankIncomeLocalPerDay: number;
  bankingIncomeTurn: number | undefined;
  dailyInterestLocal: number;
  dailyBankLoanInterestLocal: number;
  dailyBankLoanPrincipalLocal?: number;
  dailyCouponIncomeLocal: number;
  totalDebtLocal: number;
  totalCostsLocal: number;
  governmentBondSubsidyLocal: number;
  imfFacilityInterestPaidDailyLocal: number;
  imfFacilityInterestReceivedDailyLocal: number;
  income: number;
  currentLogisticsStrength: number;
  currentRdScore: number;
  marketingStrengthGrowth: number;
  marketingDecayRate: number;
  logisticsStrengthNetChange: number;
  rdScoreNetChange: number;
  /** Active product projects that the R&D budget pays before generic research. */
  rdDevelopmentProjects: RdDevelopmentFundingProject[];
  totalShares: number;
  marketCapitalization: number;
  currentSharePrice: number;
  balanceSheet: {
    assets: {
      cashOnHand: number;
      operatingReserveBalance?: number;
      sectorNPVs: {
        sectorId: SectorDetailRow["_id"];
        stateId: string;
        stateName: string;
        sectorType: string;
        dailyProfit: number;
        effectiveProfitMargin: number;
        fillAdjustedMarginPct: number | null;
        npv: number;
      }[];
      totalSectorNPV: number;
      totalOperatingNPV: number;
      bankEquity?: number;
      bankValuation?: number;
      bankNPV?: number;
      bondHoldingsValue: number;
      stockHoldingsValue: number;
      fundHoldingsValue: number;
      heldFunds: NonNullable<PortfolioHoldings["heldFunds"]>;
      imfFacilityReceivablesValue: number;
      imfFacilityReceivables: {
        borrowerCorporationId: string;
        borrowerName: string;
        sequentialId: number | undefined;
        principalOutstanding: number;
      }[];
      totalPortfolioValue: number;
      heldBonds: PortfolioHoldings["heldBondsSummary"];
      /** Paid into plants that are not finished yet. */
      constructionInProgressValue: number;
      techAssetValue: number;
      totalAssets: number;
    };
    liabilities: {
      dailyCosts: number;
      totalDebt: number;
      debtBreakdown?: Record<string, number>;
      dailyInterestCost: number;
      dailyBankLoanInterestCost?: number;
      dailyBankLoanPrincipalCost?: number;
      bondCount: number;
      bankLoanCount?: number;
    };
    equity: {
      totalEquity: number;
      bookValue: number;
      marketCapitalization: number;
    };
  };
}

/**
 * Income statement, corp taxes, bank charter, and balance sheet.
 *
 * Occupational pensions name the two cash legs the pension pass debits twice
 * a turn: the bargained contribution (a price the CEO agreed) and the deficit
 * top-up (a consequence the CEO did not). Both only ever showed up in the
 * financial transaction log, which no player surface reads.
 */
export async function computeIncomeStatement(
  inputs: IncomeStatementInputs
): Promise<IncomeStatementResult> {
  const {
    db,
    corporation,
    currentTurn,
    totals,
    wageBillAnchorPerTurnBySectorId,
    restatement,
    fxByCurrency,
    federalBudgets,
    stateBudgetsForTax,
    sectors = [],
    sectorDetails,
    portfolio,
    bankingPolicyPromise,
    gameState,
  } = inputs;
  const { totalRevenue, totalMaintenanceCosts, totalGrowthCosts, totalRegulatoryBurden } = totals;
  const { corpCurrency: pageCorpCcy, corpRate: pageCorpRate } = restatement;
  const {
    outstandingBonds,
    heldBondsSummary,
    totalBondHoldingsValue,
    dailyCouponIncome,
    totalStockHoldingsValue,
    imfReceivableRows,
    imfReceivablesPrincipal,
    dividendIncomeReceivedDaily,
    imfFacilityInterestPaidDaily,
    imfFacilityInterestReceivedDaily,
    totalDebtAnchor,
    dailyInterestAnchor,
  } = portfolio;

  const ceoSalary = corporation.ceoSalary ?? 0;
  const logisticsBudget = corporation.logisticsBudget ?? 0;
  const rdBudget = corporation.rdBudget ?? 0;

  // Occupational pensions. The pension pass debits liquidCapital twice a turn
  // under a collective agreement and both legs only ever showed up in the
  // financial transaction log, which no player surface reads, so a CEO watched
  // cash fall with nothing on the statement to name it. Two lines, not one: the
  // bargained contribution is a price the CEO agreed, the deficit top-up is a
  // consequence the CEO did not.
  const pensionCostPerTurn = await employerPensionCostForTurn(
    db,
    corporation._id,
    currentTurn,
    wageBillAnchorPerTurnBySectorId
  );
  const pensionContributionCost = anchorToCorpCapital(
    anchorPerTurnToFinancialDaily(pensionCostPerTurn.contributionAnchorPerTurn),
    pageCorpCcy,
    pageCorpRate
  );
  const pensionTopUpCost = anchorToCorpCapital(
    anchorPerTurnToFinancialDaily(pensionCostPerTurn.topUpAnchorPerTurn),
    pageCorpCcy,
    pageCorpRate
  );

  const operatingCosts =
    totalMaintenanceCosts +
    totalGrowthCosts +
    totalRegulatoryBurden +
    (totals.totalFreightCosts ?? 0) +
    (totals.totalStoreGoodsCost ?? 0) +
    corporation.marketingBudget +
    logisticsBudget +
    rdBudget +
    ceoSalary +
    pensionContributionCost +
    pensionTopUpCost;
  const operatingIncome =
    totalRevenue +
    (totals.totalSubsidyReceived ?? 0) +
    (totals.totalRivalPayout ?? 0) -
    operatingCosts;

  const domesticFederalRateByCountry = new Map<string, number>();
  const foreignFederalRateByCountry = new Map<string, number>();
  const universalRatesByCountry = new Map<string, CorporateUniversalTaxRates>();
  const universalTaxesActive = gameState
    ? resolveUniversalTaxesFromGameState(gameState)
    : universalTaxesEnabled();
  for (const fb of federalBudgets) {
    if (!fb.countryId) continue;
    const dom = fb.taxRates?.domesticCorporateTax;
    if (typeof dom === "number") domesticFederalRateByCountry.set(fb.countryId, dom);
    const fgn = fb.taxRates?.foreignCorporateTax;
    if (typeof fgn === "number") foreignFederalRateByCountry.set(fb.countryId, fgn);
    if (universalTaxesActive && fb.taxRates) {
      const rates: CorporateUniversalTaxRates = {
        exciseDuty: typeof fb.taxRates.exciseDuty === "number" ? fb.taxRates.exciseDuty : 0,
        carbonTax: typeof fb.taxRates.carbonTax === "number" ? fb.taxRates.carbonTax : 0,
        resourceWindfallTax:
          typeof fb.taxRates.resourceWindfallTax === "number" ? fb.taxRates.resourceWindfallTax : 0,
        digitalServicesTax:
          typeof fb.taxRates.digitalServicesTax === "number" ? fb.taxRates.digitalServicesTax : 0,
        stampDuty: typeof fb.taxRates.stampDuty === "number" ? fb.taxRates.stampDuty : 0,
        bankLevy: typeof fb.taxRates.bankLevy === "number" ? fb.taxRates.bankLevy : 0,
      };
      if (
        rates.exciseDuty > 0 ||
        rates.carbonTax > 0 ||
        rates.resourceWindfallTax > 0 ||
        rates.digitalServicesTax > 0 ||
        rates.stampDuty > 0 ||
        rates.bankLevy > 0
      ) {
        universalRatesByCountry.set(fb.countryId, rates);
      }
    }
  }
  const domesticStateRateByStateId = new Map<string, number>();
  const foreignStateRateByStateId = new Map<string, number>();
  for (const sb of stateBudgetsForTax) {
    const dom = sb.taxRates?.domesticCorporateTax;
    if (typeof dom === "number") domesticStateRateByStateId.set(sb._id, dom);
    const fgn = sb.taxRates?.foreignCorporateTax;
    if (typeof fgn === "number") foreignStateRateByStateId.set(sb._id, fgn);
  }

  const sectorOperatingTotal = sectorDetails.reduce((sum, s) => sum + (s.profit ?? 0), 0);
  const corpLevelCosts = sectorOperatingTotal - operatingIncome;
  const sectorRevenueTotal = sectorDetails.reduce(
    (sum, s) => sum + (s.financialRevenue ?? s.revenue ?? 0),
    0
  );
  const corpLegalStructure = getLegalStructureForCorp(corporation);
  const passThroughPhase = passThroughReformPhase(
    currentTurn,
    gameState?.passThroughOwnerTaxStartTurn
  );
  const corpTaxMultiplier = corporateTaxMultiplierFor(
    corpLegalStructure,
    passThroughPhase,
    corporation
  );
  const legalStructureTax = legalStructureTaxLabel(
    corpLegalStructure,
    passThroughPhase,
    corporation
  );
  const corpCurrency = resolveCorpLiquidCurrencyCode(corporation);
  const corpFxRate = fxRateForCorpFromMap(corporation, fxByCurrency);
  const dailyInterestLocal = anchorToCorpCapital(dailyInterestAnchor, corpCurrency, corpFxRate);
  const dailyBankLoanInterestLocal = anchorToCorpCapital(
    portfolio.dailyBankLoanInterestAnchor ?? 0,
    corpCurrency,
    corpFxRate
  );
  const dailyBankLoanPrincipalLocal = anchorToCorpCapital(
    portfolio.dailyBankLoanPrincipalAnchor ?? 0,
    corpCurrency,
    corpFxRate
  );
  // Interest paid on the corporation's own bonds and bank loans is deductible,
  // apportioned by revenue share like other overhead (matching the turn engine).
  // National enterprises have issuer bond interest waived, but still pay and
  // deduct bank-loan interest when borrowing from private banks.
  const deductibleBondInterestLocal = corporation.countryOwnerId ? 0 : dailyInterestLocal;
  const corpLevelTaxCosts =
    corpLevelCosts + deductibleBondInterestLocal + dailyBankLoanInterestLocal;
  let consolidatedTaxableNet = 0;

  let displayFederalTax = 0;
  let displayStateTax = 0;
  const federalTaxByCountry: Record<string, number> = {};
  // Tax on each country's own sectors only: the corp-wide coupon and
  // pass-through owner taxes added below have no country of their own.
  const sectorTaxByCountry: Record<string, CountryTax> = {};
  const perSectorTax = new Map<string, SectorTaxLine>();
  const projectedSectorNet = sectorDetails.map(
    (sd) =>
      (sd.profit ?? 0) -
      corpLevelTaxCosts *
        (sectorRevenueTotal > 0 ? (sd.financialRevenue ?? sd.revenue ?? 0) / sectorRevenueTotal : 0)
  );
  const lossOffsetScale = consolidatedTaxScale(projectedSectorNet);
  const corpIsStateOwned = isStateOwned(corporation);
  const universalTaxSums = {
    total: 0,
    excise: 0,
    carbon: 0,
    resourceWindfall: 0,
    digitalServices: 0,
    stampDuty: 0,
    bankLevy: 0,
  };
  const indirectUniversalBySector = new Map<
    string,
    {
      country: string;
      indirectTotal: number;
      detail: NonNullable<SectorTaxLine["universalTaxesLocal"]>;
    }
  >();

  for (const sd of sectorDetails) {
    const sectorRev = sd.financialRevenue ?? sd.revenue ?? 0;
    const revenueShare = sectorRevenueTotal > 0 ? sectorRev / sectorRevenueTotal : 0;
    const sectorNetIncome = (sd.profit ?? 0) - corpLevelTaxCosts * revenueShare;
    consolidatedTaxableNet += sectorNetIncome;
    const sectorTaxable = Math.max(0, sectorNetIncome) * lossOffsetScale;
    const sectorCountry = sd.countryId ?? corporation.countryId;
    const isDomestic = corporation.countryId === sectorCountry;
    const federalRate =
      corpTaxMultiplier *
      (isDomestic
        ? (domesticFederalRateByCountry.get(sectorCountry) ?? 0)
        : (foreignFederalRateByCountry.get(sectorCountry) ?? 0));
    const stateRate =
      corpTaxMultiplier *
      (isDomestic
        ? (domesticStateRateByStateId.get(sd.stateId) ?? 0)
        : (foreignStateRateByStateId.get(sd.stateId) ?? 0));
    const universal = assessSectorUniversalTaxes({
      countryId: sectorCountry,
      sectorType: sd.sectorType as OperatingSectorType,
      methodId: operatingMethodId(sd, currentTurn),
      hourlyRevenueAnchor: sectorRev,
      sectorTaxableProfitAnchor: sectorTaxable,
      isStateOwned: corpIsStateOwned,
      rates: universalRatesByCountry.get(sectorCountry),
    });
    const windfallTax = Math.round(universal.resourceWindfallTaxAnchor);
    const fedTax = Math.round(sectorTaxable * (federalRate / 100)) + windfallTax;
    const stTax = Math.round(sectorTaxable * (stateRate / 100));
    displayFederalTax += fedTax;
    displayStateTax += stTax;
    federalTaxByCountry[sectorCountry] = (federalTaxByCountry[sectorCountry] ?? 0) + fedTax;
    const countryTax = (sectorTaxByCountry[sectorCountry] ??= { federal: 0, state: 0 });
    countryTax.federal += fedTax;
    countryTax.state += stTax;
    const indirectTotal = Math.round(
      universal.exciseTaxAnchor +
        universal.carbonTaxAnchor +
        universal.digitalServicesTaxAnchor +
        universal.stampDutyTaxAnchor +
        universal.bankLevyTaxAnchor
    );
    if (universal.items.length > 0) {
      indirectUniversalBySector.set(sd._id.toString(), {
        country: sectorCountry,
        indirectTotal,
        detail: {
          total: indirectTotal + windfallTax,
          excise: Math.round(universal.exciseTaxAnchor),
          carbon: Math.round(universal.carbonTaxAnchor),
          resourceWindfall: windfallTax,
          digitalServices: Math.round(universal.digitalServicesTaxAnchor),
          stampDuty: Math.round(universal.stampDutyTaxAnchor),
          bankLevy: Math.round(universal.bankLevyTaxAnchor),
          carbonFactor: universal.carbonIntensity.factor,
          carbonTier: universal.carbonIntensity.tier,
        },
      });
    }
    perSectorTax.set(sd._id.toString(), {
      federalTaxPaid: fedTax,
      stateTaxPaid: stTax,
      federalTaxRate: federalRate,
      stateTaxRate: stateRate,
    });
  }

  const bankingPolicy = await bankingPolicyPromise;
  const activeBankCharter =
    corporation.bankCharter?.status === "active" ? corporation.bankCharter : null;
  const bankCurrency = activeBankCharter?.currency as CurrencyCode | undefined;
  const bankSheetOptions =
    activeBankCharter && bankingPolicy && bankCurrency
      ? {
          playerDepositsAreLiabilities: savingsReadsAuthoritative(bankingPolicy, bankCurrency),
        }
      : {};
  const bankFxRate = bankCurrency ? (fxByCurrency.get(bankCurrency) ?? 1) : 1;
  const bankBookEquityAnchor = activeBankCharter
    ? bankBookEquity(activeBankCharter, bankSheetOptions) / bankFxRate
    : 0;
  const bankValuationAnchor = activeBankCharter
    ? bankValuation(activeBankCharter, bankSheetOptions) / bankFxRate
    : 0;
  const bankIncomePerTurnAnchor = activeBankCharter
    ? bankIncomeIncludingUnbookedSovereignAssets(activeBankCharter) / bankFxRate
    : 0;
  const bankIncomeLocalPerDay = anchorToCorpCapital(
    bankIncomePerTurnAnchor * TURNS_PER_DAY,
    corpCurrency,
    corpFxRate
  );
  const bankNpvLocal = anchorToCorpCapital(
    bankNpvFromPerTurnIncome(bankIncomePerTurnAnchor),
    corpCurrency,
    corpFxRate
  );
  const bankBookEquityLocal = anchorToCorpCapital(bankBookEquityAnchor, corpCurrency, corpFxRate);
  const bankValuationLocal = anchorToCorpCapital(bankValuationAnchor, corpCurrency, corpFxRate);
  const dailyCouponIncomeLocal = anchorToCorpCapital(dailyCouponIncome, corpCurrency, corpFxRate);

  const corpHomeCountryFedRate = domesticFederalRateByCountry.get(corporation.countryId) ?? 0;
  const latestSettledBondCouponIncomeLocal = portfolio.latestCorpIncomeRow?.settledBondCouponIncome;
  const receivedCouponIncomeDailyLocal =
    (typeof latestSettledBondCouponIncomeLocal === "number" &&
    Number.isFinite(latestSettledBondCouponIncomeLocal)
      ? Math.max(0, latestSettledBondCouponIncomeLocal)
      : 0) * TURNS_PER_DAY;
  let bondCouponFedTaxLocal = Math.round(
    bondCouponFederalTax({
      treasuryCashLedgerEnabled: inputs.treasuryCashLedgerEnabled === true,
      accruedCouponIncome: dailyCouponIncomeLocal,
      receivedCouponIncome: receivedCouponIncomeDailyLocal,
      taxMultiplier: corpTaxMultiplier,
      federalRatePct: corpHomeCountryFedRate,
    })
  );
  if (bondCouponFedTaxLocal > 0) {
    displayFederalTax += bondCouponFedTaxLocal;
    federalTaxByCountry[corporation.countryId] =
      (federalTaxByCountry[corporation.countryId] ?? 0) + bondCouponFedTaxLocal;
  }
  // Pass-through owner tax: owners are taxed on all profit, collected at source.
  let passThroughOwnerTaxLocal = 0;
  if (
    passThroughTaxMode(corpLegalStructure, corporation) === "ownerFlowThrough" &&
    passThroughPhase > 0
  ) {
    const hq = corporation.headquartersState;
    const homeBudget = federalBudgets.find((b) => b.countryId === corporation.countryId);
    const hqBudget = hq ? stateBudgetsForTax.find((b) => b._id === hq) : undefined;
    const ownerTax = passThroughOwnerTax({
      taxableProfit: netPassThroughProfit(consolidatedTaxableNet, dailyCouponIncomeLocal),
      phase: passThroughPhase,
      rates: blendedOwnerRate(
        (corporation.shareholders ?? []).map((sh) => ({
          personal: !!sh.characterId || !!sh.imperialCharacterId,
          shares: sh.shares,
        })),
        corporation.totalShares ?? 0,
        {
          personalNationalPct:
            homeBudget?.taxRates?.incomeTaxHigh ?? homeBudget?.taxRates?.incomeTax ?? 0,
          personalStatePct: hqBudget?.taxRates?.incomeTaxHigh ?? hqBudget?.taxRates?.incomeTax ?? 0,
          corporateNationalPct: corpHomeCountryFedRate,
          corporateStatePct: hq ? (domesticStateRateByStateId.get(hq) ?? 0) : 0,
        }
      ),
    });
    passThroughOwnerTaxLocal = Math.round(ownerTax.national + ownerTax.state);
    displayFederalTax += Math.round(ownerTax.national);
    displayStateTax += Math.round(ownerTax.state);
    federalTaxByCountry[corporation.countryId] =
      (federalTaxByCountry[corporation.countryId] ?? 0) + Math.round(ownerTax.national);
  }
  // Tax loss carryforward: the banked losses offset up to 80% of taxable
  // profit, as the turn applies it (rules/lossCarryforward).
  const lossBankLocal = anchorToCorpCapital(
    corporation.taxLossCarryforward?.anchor ?? 0,
    corpCurrency,
    corpFxRate
  );
  const lossCarry = applyLossCarryforward(
    consolidatedTaxableNet + Math.max(0, dailyCouponIncomeLocal),
    lossBankLocal * TURNS_PER_DAY
  );
  if (lossCarry.taxScale < 1) {
    displayFederalTax = Math.round(displayFederalTax * lossCarry.taxScale);
    displayStateTax = Math.round(displayStateTax * lossCarry.taxScale);
    passThroughOwnerTaxLocal = Math.round(passThroughOwnerTaxLocal * lossCarry.taxScale);
    bondCouponFedTaxLocal = Math.round(bondCouponFedTaxLocal * lossCarry.taxScale);
    for (const cc of Object.keys(federalTaxByCountry)) {
      federalTaxByCountry[cc] = Math.round(federalTaxByCountry[cc] * lossCarry.taxScale);
    }
    for (const tax of perSectorTax.values()) {
      tax.federalTaxPaid = Math.round(tax.federalTaxPaid * lossCarry.taxScale);
      tax.stateTaxPaid = Math.round(tax.stateTaxPaid * lossCarry.taxScale);
    }
    for (const tax of Object.values(sectorTaxByCountry)) {
      tax.federal = Math.round(tax.federal * lossCarry.taxScale);
      tax.state = Math.round(tax.state * lossCarry.taxScale);
    }
  }
  // Indirect universal corporate levies (excise, carbon, digital, stamp, bank levy) are
  // activity-based and apply after income-tax loss carryforward scaling (matching turn engine).
  for (const [sectorIdStr, entry] of indirectUniversalBySector) {
    const scaledWindfall = Math.round(entry.detail.resourceWindfall * lossCarry.taxScale);
    const totalSectorUniv = entry.indirectTotal + scaledWindfall;
    const detail = {
      ...entry.detail,
      resourceWindfall: scaledWindfall,
      total: totalSectorUniv,
    };
    universalTaxSums.total += detail.total;
    universalTaxSums.excise += detail.excise;
    universalTaxSums.carbon += detail.carbon;
    universalTaxSums.resourceWindfall += detail.resourceWindfall;
    universalTaxSums.digitalServices += detail.digitalServices;
    universalTaxSums.stampDuty += detail.stampDuty;
    universalTaxSums.bankLevy += detail.bankLevy;
    if (entry.indirectTotal > 0) {
      displayFederalTax += entry.indirectTotal;
      federalTaxByCountry[entry.country] =
        (federalTaxByCountry[entry.country] ?? 0) + entry.indirectTotal;
      const countryTax = (sectorTaxByCountry[entry.country] ??= { federal: 0, state: 0 });
      countryTax.federal += entry.indirectTotal;
    }
    const line = perSectorTax.get(sectorIdStr);
    if (line) {
      line.federalTaxPaid += entry.indirectTotal;
      line.universalTaxesLocal = detail;
    }
  }
  const taxLossCarryforwardLocal = Math.round(lossBankLocal);
  const corporateTax = displayFederalTax + displayStateTax;
  const imfFacilityInterestPaidDailyLocal = anchorToCorpCapital(
    imfFacilityInterestPaidDaily,
    corpCurrency,
    corpFxRate
  );
  const imfFacilityInterestReceivedDailyLocal = anchorToCorpCapital(
    imfFacilityInterestReceivedDaily,
    corpCurrency,
    corpFxRate
  );
  const totalDebtLocal = anchorToCorpCapital(totalDebtAnchor, corpCurrency, corpFxRate);
  const totalCostsLocal = operatingCosts + dailyInterestLocal + dailyBankLoanInterestLocal;
  const isNatcorp = !!corporation.countryOwnerId;
  const governmentBondSubsidyLocal = isNatcorp ? dailyInterestLocal : 0;
  const income =
    operatingIncome -
    corporateTax +
    dailyCouponIncomeLocal -
    dailyInterestLocal -
    dailyBankLoanInterestLocal +
    governmentBondSubsidyLocal -
    imfFacilityInterestPaidDailyLocal +
    imfFacilityInterestReceivedDailyLocal +
    dividendIncomeReceivedDaily;

  const currentLogisticsStrength = corporation.logisticsStrength ?? 0;
  const currentRdScore = corporation.rdScore ?? 0;
  const strengthUpkeepStage = await loadStrengthUpkeepStage(db);
  const rdDevelopmentProjects = await loadRdDevelopmentProjects(db, String(corporation._id));
  const {
    marketingStrengthGrowth,
    marketingDecayRate,
    logisticsStrengthNetChange,
    rdScoreNetChange,
  } = calculateCorpStrengthProjection(
    {
      marketingBudget: corporation.marketingBudget,
      marketingStrength: corporation.marketingStrength ?? 0,
      logisticsBudget,
      logisticsStrength: currentLogisticsStrength,
      rdBudget: corporation.rdBudget ?? 0,
      rdScore: currentRdScore,
      liquidCurrencyCode: corpCurrency,
      strengthUpkeepStage,
      rdDevelopmentProjects,
    },
    corpFxRate
  );

  const totalShares = corporation.totalShares ?? 10_000_000;
  const marketCapitalization = getRoundedPublicMarketCap(corporation, totalShares);
  const GAME_DAYS_PER_YEAR = TURNS_PER_YEAR / TURNS_PER_DAY;
  const toLocal = (anchor: number) => anchorToCorpCapital(anchor, corpCurrency, corpFxRate);
  const eraUnitScale = getEraUnitScale(gameState?.preset);
  const storedSectors = new Map(sectors.map((sector) => [String(sector._id), sector]));
  const groupShares = await loadGroupNationalShares(db, corporation._id, sectors);
  const rawSectorNPVs = sectorDetails.map((sector) => {
    const stored = storedSectors.get(String(sector._id));
    const settled = stored
      ? settledSectorValueAnchor(
          stored,
          stored.valuationProfitHistory,
          gameState?.currentYear,
          eraUnitScale
        )
      : null;
    const yearlyProfit = sector.profit * GAME_DAYS_PER_YEAR;
    // A site that has not settled a turn yet has only its projected profit to go on.
    const npv = Math.round(
      settled !== null ? toLocal(settled) : Math.max(0, yearlyProfit / NPV_ANNUAL_DISCOUNT_RATE)
    );
    return {
      sectorId: sector._id,
      stateId: sector.stateId,
      stateName: sector.stateName,
      sectorType: sector.sectorType,
      dailyProfit: sector.profit,
      effectiveProfitMargin: sector.effectiveProfitMargin,
      fillAdjustedMarginPct: sector.fillAdjustedMarginPct ?? null,
      npv,
    };
  });
  const { netMultiplier } = computeSectorPortfolioBookMultiplier(
    rawSectorNPVs.map((s) => ({
      sectorType: s.sectorType,
      value: s.npv,
      nationalSharePct: groupShares.get(String(s.sectorId)) ?? 0,
    }))
  );
  // One multiplier on every site, so the rows add up to the total.
  const sectorNPVs = rawSectorNPVs.map((s) => ({ ...s, npv: Math.round(s.npv * netMultiplier) }));
  const totalSectorNPV = sectorNPVs.reduce((sum, s) => sum + s.npv, 0);
  const currentSharePrice = Math.round((corporation.sharePrice ?? MIN_SHARE_PRICE) * 100) / 100;
  const assetBasis = {
    operatingReserveBalance: corporation.operatingReserveBalance ?? 0,
    bankValuation: bankValuationLocal,
    bankNPV: bankNpvLocal,
    bondHoldingsValue: toLocal(totalBondHoldingsValue),
    stockHoldingsValue: toLocal(totalStockHoldingsValue),
    fundHoldingsValue: toLocal(portfolio.totalFundHoldingsValue ?? 0),
    imfFacilityReceivablesValue: toLocal(imfReceivablesPrincipal),
    constructionInProgressValue: toLocal(sumConstructionInProgressAnchor(sectors, currentTurn)),
    techAssetValue: toLocal(computeTechAssetValueAnchor(corporation, gameState?.currentYear)),
  };
  const totalAssets = Math.round(
    corporation.liquidCapital +
      totalSectorNPV +
      Object.values(assetBasis).reduce((sum, value) => sum + value, 0)
  );
  // Cash keeps the same rounding as the live balance in the cash flow bridge.
  const cashOnHand = Math.round(corporation.liquidCapital);
  const assets = roundStatementRows(assetBasis, totalAssets - cashOnHand - totalSectorNPV);
  const totalDebt = Math.round(totalDebtLocal);
  const localDebtRows = Object.fromEntries(
    Object.entries(portfolio.debtBreakdownAnchor ?? {}).map(([key, value]) => [key, toLocal(value)])
  );
  const debtBreakdown =
    Object.keys(localDebtRows).length > 0
      ? roundStatementRows(localDebtRows, totalDebt)
      : undefined;
  const totalPortfolioValue =
    assets.bondHoldingsValue +
    assets.stockHoldingsValue +
    assets.fundHoldingsValue +
    assets.imfFacilityReceivablesValue;
  const imfReceivableAmounts = roundStatementRows(
    Object.fromEntries(imfReceivableRows.map((row, i) => [i, toLocal(row.principalOutstanding)])),
    assets.imfFacilityReceivablesValue
  );
  const portfolioValueForAlternateEquity = toLocal(
    totalStockHoldingsValue +
      totalBondHoldingsValue +
      (portfolio.totalFundHoldingsValue ?? 0) +
      imfReceivablesPrincipal
  );

  const balanceSheet: IncomeStatementResult["balanceSheet"] = {
    assets: {
      cashOnHand,
      ...(assets.operatingReserveBalance > 0 && {
        operatingReserveBalance: assets.operatingReserveBalance,
      }),
      sectorNPVs,
      totalSectorNPV,
      totalOperatingNPV: totalSectorNPV + assets.bankNPV,
      ...(activeBankCharter
        ? {
            bankEquity: Math.round(bankBookEquityLocal),
            bankValuation: assets.bankValuation,
            bankNPV: assets.bankNPV,
          }
        : {}),
      bondHoldingsValue: assets.bondHoldingsValue,
      stockHoldingsValue: assets.stockHoldingsValue,
      fundHoldingsValue: assets.fundHoldingsValue,
      heldFunds: portfolio.heldFunds ?? [],
      imfFacilityReceivablesValue: assets.imfFacilityReceivablesValue,
      imfFacilityReceivables: imfReceivableRows.map((r, i) => ({
        borrowerCorporationId: r.borrowerCorporationId,
        borrowerName: r.borrowerName,
        sequentialId: r.sequentialId,
        principalOutstanding: imfReceivableAmounts[i]!,
      })),
      totalPortfolioValue,
      heldBonds: heldBondsSummary,
      constructionInProgressValue: assets.constructionInProgressValue,
      techAssetValue: assets.techAssetValue,
      totalAssets,
    },
    liabilities: {
      dailyCosts: Math.round(operatingCosts),
      totalDebt,
      ...(debtBreakdown ? { debtBreakdown } : {}),
      dailyInterestCost: Math.round(dailyInterestLocal),
      dailyBankLoanInterestCost: Math.round(dailyBankLoanInterestLocal),
      dailyBankLoanPrincipalCost: Math.round(dailyBankLoanPrincipalLocal),
      bondCount: outstandingBonds.length,
      bankLoanCount: portfolio.activeBankLoanCount ?? 0,
    },
    equity: {
      totalEquity:
        corporation.liquidCapital +
        totalSectorNPV +
        Math.round(portfolioValueForAlternateEquity) +
        Math.round(assetBasis.constructionInProgressValue) +
        Math.round(assetBasis.techAssetValue) -
        (isNatcorp ? 0 : totalDebt),
      bookValue: totalAssets - totalDebt,
      marketCapitalization: Math.round(marketCapitalization),
    },
  };

  return {
    ceoSalary,
    logisticsBudget,
    rdBudget,
    pensionContributionCost,
    pensionTopUpCost,
    pensionSchemesInDeficit: pensionCostPerTurn.schemesInDeficit,
    operatingCosts,
    operatingIncome,
    displayFederalTax,
    passThroughOwnerTaxLocal,
    bondCouponFederalTaxLocal: bondCouponFedTaxLocal,
    universalTaxesLocal: universalTaxSums,
    taxLossCarryforwardLocal,
    legalStructureTax,
    passThroughPhase,
    displayStateTax,
    federalTaxByCountry,
    sectorTaxByCountry,
    perSectorTax,
    corporateTax,
    corpTaxMultiplier,
    corpLegalStructure,
    corpCurrency,
    corpFxRate,
    bankIncomeLocalPerDay,
    bankingIncomeTurn: activeBankCharter?.lastBankingIncomeTurn ?? undefined,
    dailyInterestLocal,
    dailyBankLoanInterestLocal,
    dailyBankLoanPrincipalLocal,
    dailyCouponIncomeLocal,
    totalDebtLocal,
    totalCostsLocal,
    governmentBondSubsidyLocal,
    imfFacilityInterestPaidDailyLocal,
    imfFacilityInterestReceivedDailyLocal,
    income,
    currentLogisticsStrength,
    currentRdScore,
    marketingStrengthGrowth,
    marketingDecayRate,
    logisticsStrengthNetChange,
    rdScoreNetChange,
    rdDevelopmentProjects,
    totalShares,
    marketCapitalization,
    currentSharePrice,
    balanceSheet,
  };
}
