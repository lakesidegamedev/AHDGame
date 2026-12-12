import type { OperatingSectorType } from "@/lib/constants/corporationsTables";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import type { IncomeShares } from "@/lib/budget/rules/incomeTaxTiers";
import { applyEraRevenueCap } from "@/lib/budget/rules/revenueCap";
import {
  isUniversalTaxKey,
  nettedUniversalTaxRevenue,
  splitPersonalTaxBases,
  universalTaxProxyBase,
  type UniversalTaxKey,
} from "@/lib/budget/rules/universalTaxes";
import type { ProgramBonusSpec } from "./bonuses";
import { appropriationEffectStrength } from "./effectStrength";
import {
  MAX_SUPPLY_PERCENT,
  OMNIBUS_YEARS,
  escalatedSupplyPercent,
  type SupplyEscalation,
} from "./omnibus";
import type { SupplyPlan } from "../rules";
import type { SupplyStatement, SupplyStatementLine } from "./statement";

export const OMNIBUS_TAX_TYPES = [
  "incomeTaxLow",
  "incomeTaxMiddle",
  "incomeTaxHigh",
  "capitalGainsTaxLow",
  "capitalGainsTaxMiddle",
  "capitalGainsTaxHigh",
  "domesticCorporateTax",
  "foreignCorporateTax",
  "payrollTax",
  "salesTax",
  "tariffs",
  "exciseDuty",
  "carbonTax",
  "resourceWindfallTax",
  "digitalServicesTax",
  "stampDuty",
  "bankLevy",
  "estateTax",
  "wealthTax",
] as const;

export type OmnibusTaxType = (typeof OMNIBUS_TAX_TYPES)[number];

export interface OmnibusTaxChange {
  taxType: OmnibusTaxType;
  rate: number;
}

export interface OmnibusProgramStart {
  programId: string;
  level: 1 | 2 | 3 | 4;
  /** Optional Year 1 funding slider rate (0..200, default 100). */
  percent?: number;
  title?: string;
}

export interface OmnibusSubsidyChange {
  scopeType: "economy_wide" | "sector";
  targetSectorType?: OperatingSectorType;
  domesticOnly: boolean;
  /** 0 = end/inactive, 1..200 = active intensity % (100% = standard +7.5pp margin). */
  percent: number;
}

export type OmnibusTaxGroup =
  | "Personal Income & Capital"
  | "Corporate & Sectoral"
  | "Consumption, Carbon & Trade"
  | "Wealth, Estate & Financial";

export interface OmnibusRealEconomyTaxSlice {
  /** Annualized real corporate/bank covered base netted out of the GDP proxy base (local currency). */
  coveredBaseAnnual: number;
  /** Annualized method-adjusted real taxable base (local currency; e.g. 0 for solar/wind/nuclear). */
  taxableBaseAnnual: number;
  /** Latest annualized real receipts at the current rate (local currency). */
  currentReceiptsAnnual: number;
  /** Number of active paying entities (sectors or banks). */
  payerCount: number;
  /** Optional count of zero-emission / exempt entities (e.g. solar/wind/nuclear plants for Carbon Tax). */
  exemptEntityCount?: number;
}

export interface OmnibusTaxLever {
  taxType: OmnibusTaxType;
  label: string;
  group: OmnibusTaxGroup;
  currentRate: number;
  minRate: number;
  maxRate: number;
  step: number;
  baseAmount: number;
  currentRevenue: number;
  /** True when the lever directly moves national budget receipts. */
  affectsBudgetReceipts: boolean;
  /** True when this tax directly deducts cash from operating corporations or private banks. */
  pullsFromRealEconomy?: boolean;
  /** Real vs background economy breakdown (present for netted corporate/bank taxes). */
  realEconomyBase?: number;
  backgroundEconomyBase?: number;
  exemptEntityCount?: number;
  note?: string;
}

export interface OmnibusRevenueContext {
  gdp: number;
  eraYear: number | null;
  countryId: string;
  currencyCode: string;
  /** False keeps legacy excise/stamp bases and hides universal-only taxes. */
  universalTaxesEnabled?: boolean;
  incomeTaxShares: IncomeShares;
  taxBases: {
    taxableIncome: number;
    domesticCorporateProfits: number;
    foreignCorporateProfits: number;
    wagesAndSalaries: number;
    importValue: number;
    taxableSales: number;
  };
  /** Live real-economy slices per universal tax key (annualized local currency) for exact netting. */
  universalRealSlices?: Partial<Record<UniversalTaxKey, OmnibusRealEconomyTaxSlice>>;
  currentRates: Record<OmnibusTaxType, number>;
  levers: OmnibusTaxLever[];
  nonTaxReceipts: {
    lawRevenue: number;
    /** Country-specific statutory taxes outside universal sliders (e.g. DE Soli, CN LVAT/UMCT, IE USC/LPT). */
    countrySpecificTaxes?: number;
    healthcareIncome: number;
    other: number;
  };
  currentTotalRevenue: number;
}

export interface OmnibusStartableLevel {
  level: 1 | 2 | 3 | 4;
  name: string;
  description: string;
  annualCost: number;
  bonuses: ProgramBonusSpec[];
}

export interface OmnibusAvailableProgram {
  programId: string;
  title: string;
  domain: string;
  description: string;
  levels: OmnibusStartableLevel[];
}

export interface OmnibusSubsidyOption {
  scopeType: "economy_wide" | "sector";
  targetSectorType?: OperatingSectorType;
  label: string;
  currentActive: boolean;
  currentDomesticOnly: boolean;
  currentPercent: number;
  annualCostAt100All: number;
  annualCostAt100Domestic: number;
  qualifyingSectorsAll: number;
  qualifyingSectorsDomestic: number;
}

export interface OmnibusSubsidyContext {
  marginBonusAt100Pp: number;
  currentTotalAnnualCost: number;
  economyWide: OmnibusSubsidyOption;
  sectors: OmnibusSubsidyOption[];
}

export interface PreviousOmnibusPreset {
  billId: string;
  title: string;
  fiscalYear: number | null;
  enactedTurn: number | null;
  plan: SupplyPlan;
}

export interface OmnibusFiscalContext {
  revenue: OmnibusRevenueContext;
  subsidies: OmnibusSubsidyContext;
  availablePrograms: OmnibusAvailableProgram[];
  previousOmnibus: PreviousOmnibusPreset | null;
}

export interface ProjectedTaxLever extends OmnibusTaxLever {
  proposedRate: number;
  proposedRevenue: number;
  revenueDelta: number;
  proposedRealRevenue?: number;
  proposedBackgroundRevenue?: number;
}

export interface ProjectedOmnibusRevenue {
  levers: ProjectedTaxLever[];
  baselineTaxLike: number;
  proposedTaxLike: number;
  baselineCapReduction: number;
  proposedCapReduction: number;
  nonTaxTotal: number;
  baselineTotal: number;
  proposedTotal: number;
  delta: number;
}

export interface ProjectedSubsidyLine extends OmnibusSubsidyOption {
  proposedDomesticOnly: boolean;
  proposedPercent: number;
  currentAnnualCost: number;
  proposedAnnualCost: number;
  annualCostDelta: number;
  proposedMarginBonusPp: number;
}

export interface ProjectedOmnibusSubsidies {
  economyWide: ProjectedSubsidyLine;
  sectors: ProjectedSubsidyLine[];
  currentTotalAnnualCost: number;
  proposedTotalAnnualCost: number;
  annualCostDelta: number;
}

export interface OmnibusYearBalance {
  yearNumber: number;
  fiscalYear: number | null;
  revenue: number;
  spending: number;
  surplus: number;
}

export interface OmnibusFiscalSummary {
  revenue: ProjectedOmnibusRevenue;
  subsidies: ProjectedOmnibusSubsidies;
  cancelledCount: number;
  cancelledYearOneSavings: number;
  startedCount: number;
  startedYearOneCost: number;
  baselineYearOneSpending: number;
  proposedYearOneSpending: number;
  spendingDelta: number;
  baselineYearOneBalance: number;
  proposedYearOneBalance: number;
  balanceDelta: number;
  years: OmnibusYearBalance[];
  durationYears?: number;
  fourYearRevenue: number;
  fourYearSpending: number;
  fourYearBalance: number;
}

export function isValidOmnibusTaxType(value: unknown): value is OmnibusTaxType {
  return typeof value === "string" && (OMNIBUS_TAX_TYPES as readonly string[]).includes(value);
}

export function subsidyKey(
  scopeType: "economy_wide" | "sector",
  targetSectorType?: string
): string {
  return scopeType === "economy_wide" ? "economy_wide" : `sector:${targetSectorType ?? ""}`;
}

export function projectOmnibusRevenue(
  context: OmnibusRevenueContext,
  taxChanges: readonly OmnibusTaxChange[] | undefined
): ProjectedOmnibusRevenue {
  const overrideMap = new Map<OmnibusTaxType, number>(
    (taxChanges ?? []).map((change) => [change.taxType, change.rate])
  );
  const proposedRates: Record<OmnibusTaxType, number> = { ...context.currentRates };
  for (const [taxType, rate] of overrideMap) {
    if (Number.isFinite(rate)) proposedRates[taxType] = Math.max(0, Math.min(100, rate));
  }

  const shares = context.incomeTaxShares;
  const bases = context.taxBases;
  const universalActive = context.universalTaxesEnabled !== false;
  const personalSplit = splitPersonalTaxBases(bases.taxableIncome, shares);

  const universalBreakdown = (
    key: UniversalTaxKey,
    ratePct: number
  ): {
    total: number;
    real: number;
    background: number;
    realBase: number;
    backgroundBase: number;
  } => {
    const proxyBase = universalTaxProxyBase(key, context.gdp, context.countryId, ratePct);
    const slice = context.universalRealSlices?.[key];
    const coveredBase = slice?.coveredBaseAnnual ?? 0;
    const taxableBase = slice?.taxableBaseAnnual ?? 0;
    const currentRate = context.currentRates[key] ?? 0;
    const realReceipts =
      ratePct <= 0
        ? 0
        : slice &&
            currentRate > 0 &&
            Math.abs(ratePct - currentRate) < 1e-6 &&
            slice.currentReceiptsAnnual > 0
          ? slice.currentReceiptsAnnual
          : taxableBase * (ratePct / 100);
    const netted = nettedUniversalTaxRevenue({
      proxyBaseLocal: proxyBase,
      ratePct,
      annualizedRealReceiptsLocal: realReceipts,
      annualizedCoveredBaseLocal: coveredBase,
    });
    return {
      total: netted.totalReceiptsLocal,
      real: netted.realReceiptsLocal,
      background: netted.backgroundReceiptsLocal,
      realBase: taxableBase,
      backgroundBase: netted.backgroundBaseLocal,
    };
  };

  const leverRevenue = (taxType: OmnibusTaxType, rates: Record<OmnibusTaxType, number>): number => {
    switch (taxType) {
      case "incomeTaxLow":
        return (
          (universalActive ? personalSplit.ordinaryLow : bases.taxableIncome * shares.low) *
          ((rates.incomeTaxLow ?? 0) / 100)
        );
      case "incomeTaxMiddle":
        return (
          (universalActive ? personalSplit.ordinaryMiddle : bases.taxableIncome * shares.middle) *
          ((rates.incomeTaxMiddle ?? 0) / 100)
        );
      case "incomeTaxHigh":
        return (
          (universalActive ? personalSplit.ordinaryHigh : bases.taxableIncome * shares.high) *
          ((rates.incomeTaxHigh ?? 0) / 100)
        );
      case "capitalGainsTaxLow":
        return universalActive
          ? personalSplit.capitalGainsLow * ((rates.capitalGainsTaxLow ?? 0) / 100)
          : 0;
      case "capitalGainsTaxMiddle":
        return universalActive
          ? personalSplit.capitalGainsMiddle * ((rates.capitalGainsTaxMiddle ?? 0) / 100)
          : 0;
      case "capitalGainsTaxHigh":
        return universalActive
          ? personalSplit.capitalGainsHigh * ((rates.capitalGainsTaxHigh ?? 0) / 100)
          : 0;
      case "domesticCorporateTax":
        return bases.domesticCorporateProfits * ((rates.domesticCorporateTax ?? 0) / 100);
      case "foreignCorporateTax":
        return bases.foreignCorporateProfits * ((rates.foreignCorporateTax ?? 0) / 100);
      case "payrollTax":
        return bases.wagesAndSalaries * ((rates.payrollTax ?? 0) / 100);
      case "salesTax":
        return bases.taxableSales * ((rates.salesTax ?? 0) / 100);
      case "tariffs":
        return bases.importValue * ((rates.tariffs ?? 0) / 100);
      default:
        if (!isUniversalTaxKey(taxType)) return 0;
        if (!universalActive) {
          if (taxType === "stampDuty") return context.gdp * 0.02 * ((rates.stampDuty ?? 0) / 100);
          if (taxType === "exciseDuty")
            return context.gdp * 0.015 * ((rates.exciseDuty ?? 0) / 100);
          return 0;
        }
        return universalBreakdown(taxType, rates[taxType] ?? 0).total;
    }
  };

  const levers: ProjectedTaxLever[] = context.levers.map((lever) => {
    const proposedRate = proposedRates[lever.taxType] ?? lever.currentRate;
    const currentRev = lever.affectsBudgetReceipts
      ? leverRevenue(lever.taxType, context.currentRates)
      : 0;
    const proposedRev = lever.affectsBudgetReceipts
      ? leverRevenue(lever.taxType, proposedRates)
      : 0;
    const univ =
      universalActive && isUniversalTaxKey(lever.taxType)
        ? universalBreakdown(lever.taxType, proposedRate)
        : null;
    return {
      ...lever,
      currentRevenue: currentRev,
      proposedRate,
      proposedRevenue: proposedRev,
      revenueDelta: proposedRev - currentRev,
      ...(univ
        ? {
            proposedRealRevenue: univ.real,
            proposedBackgroundRevenue: univ.background,
            realEconomyBase: univ.realBase,
            backgroundEconomyBase: univ.backgroundBase,
          }
        : {}),
    };
  });

  const calcTaxLike = (rates: Record<OmnibusTaxType, number>) => {
    let sum =
      context.nonTaxReceipts.lawRevenue + (context.nonTaxReceipts.countrySpecificTaxes ?? 0);
    for (const taxType of OMNIBUS_TAX_TYPES) {
      sum += leverRevenue(taxType, rates);
    }
    return sum;
  };

  const baselineTaxLike = calcTaxLike(context.currentRates);
  const proposedTaxLike = calcTaxLike(proposedRates);
  const baselineAfterCap = applyEraRevenueCap(
    baselineTaxLike,
    context.gdp,
    context.eraYear,
    context.countryId
  );
  const proposedAfterCap = applyEraRevenueCap(
    proposedTaxLike,
    context.gdp,
    context.eraYear,
    context.countryId
  );
  const nonTaxTotal = context.nonTaxReceipts.healthcareIncome + context.nonTaxReceipts.other;
  const baselineTotal = baselineAfterCap + nonTaxTotal;
  const proposedTotal = proposedAfterCap + nonTaxTotal;

  return {
    levers,
    baselineTaxLike,
    proposedTaxLike,
    baselineCapReduction: baselineTaxLike - baselineAfterCap,
    proposedCapReduction: proposedTaxLike - proposedAfterCap,
    nonTaxTotal,
    baselineTotal,
    proposedTotal,
    delta: proposedTotal - baselineTotal,
  };
}

export function projectOmnibusSubsidies(
  context: OmnibusSubsidyContext,
  changes: readonly OmnibusSubsidyChange[] | undefined
): ProjectedOmnibusSubsidies {
  const byKey = new Map<string, OmnibusSubsidyChange>(
    (changes ?? []).map((change) => [subsidyKey(change.scopeType, change.targetSectorType), change])
  );

  const projectOne = (option: OmnibusSubsidyOption): ProjectedSubsidyLine => {
    const override = byKey.get(subsidyKey(option.scopeType, option.targetSectorType));
    const currentPercent = option.currentActive ? option.currentPercent : 0;
    const currentBase = option.currentDomesticOnly
      ? option.annualCostAt100Domestic
      : option.annualCostAt100All;
    const currentAnnualCost = (currentBase * currentPercent) / 100;

    const proposedDomesticOnly = override ? override.domesticOnly : option.currentDomesticOnly;
    const proposedPercent = override
      ? Math.max(0, Math.min(MAX_SUPPLY_PERCENT, Math.round(override.percent)))
      : currentPercent;
    const proposedBase = proposedDomesticOnly
      ? option.annualCostAt100Domestic
      : option.annualCostAt100All;
    const proposedAnnualCost = (proposedBase * proposedPercent) / 100;

    return {
      ...option,
      proposedDomesticOnly,
      proposedPercent,
      currentAnnualCost,
      proposedAnnualCost,
      annualCostDelta: proposedAnnualCost - currentAnnualCost,
      proposedMarginBonusPp: (context.marginBonusAt100Pp * proposedPercent) / 100,
    };
  };

  const economyWide = projectOne(context.economyWide);
  const sectors = context.sectors.map(projectOne);
  const all = [economyWide, ...sectors];
  const currentTotalAnnualCost = all.reduce((sum, item) => sum + item.currentAnnualCost, 0);
  const proposedTotalAnnualCost = all.reduce((sum, item) => sum + item.proposedAnnualCost, 0);

  return {
    economyWide,
    sectors,
    currentTotalAnnualCost,
    proposedTotalAnnualCost,
    annualCostDelta: proposedTotalAnnualCost - currentTotalAnnualCost,
  };
}

/**
 * Build synthetic SupplyStatementLine entries for newly started programs so
 * their metric bonuses flow cleanly into summarizeNationalBonusImpacts().
 */
export function startedProgramStatementLines(
  availablePrograms: readonly OmnibusAvailableProgram[],
  startedPrograms: readonly OmnibusProgramStart[] | undefined
): SupplyStatementLine[] {
  if (!startedPrograms?.length) return [];
  const byId = new Map(availablePrograms.map((prog) => [prog.programId, prog]));
  const out: SupplyStatementLine[] = [];
  for (const started of startedPrograms) {
    const def = byId.get(started.programId);
    if (!def) continue;
    const lvl = def.levels.find((item) => item.level === started.level);
    if (!lvl) continue;
    const pct = Math.max(0, Math.min(MAX_SUPPLY_PERCENT, started.percent ?? 100));
    out.push({
      id: `started:${def.programId}`,
      programId: def.programId,
      title: def.title,
      category: def.domain,
      domain: def.domain,
      enactedLevel: lvl.level,
      enactedLevelName: lvl.name,
      description: lvl.description,
      kind: "annual",
      source: "program",
      baselineAnnual: lvl.annualCost,
      fixed: false,
      editable: true,
      currentPercent: 0,
      currentPeriodPercent: 0,
      nextPeriodPercent: 0,
      proposedPercent: pct,
      currentAnnual: 0,
      proposedAnnual: (lvl.annualCost * pct) / 100,
      proposedEffectStrength: appropriationEffectStrength(pct / 100),
      bonuses: lvl.bonuses,
    });
  }
  return out;
}

export function buildOmnibusFiscalSummary(input: {
  statement: SupplyStatement;
  plan: SupplyPlan;
  fiscalContext: OmnibusFiscalContext;
}): OmnibusFiscalSummary {
  const { statement, plan, fiscalContext } = input;
  const revenue = projectOmnibusRevenue(fiscalContext.revenue, plan.taxChanges);
  const subsidies = projectOmnibusSubsidies(fiscalContext.subsidies, plan.subsidyChanges);

  const cancelledSet = new Set(plan.cancelledPrograms ?? []);
  const startedLines = startedProgramStatementLines(
    fiscalContext.availablePrograms,
    plan.startedPrograms
  );

  // Note: projectSupplyStatement already zeros annual & effect for cancelledPrograms
  // when cancelledPrograms are forced to 0% in the statement; compute exact savings vs current.
  let cancelledYearOneSavings = 0;
  let cancelledCount = 0;
  for (const line of statement.lines) {
    if (line.programId && cancelledSet.has(line.programId) && !line.fixed) {
      cancelledCount++;
      cancelledYearOneSavings += line.currentAnnual ?? 0;
    }
  }

  const startedYearOneCost = startedLines.reduce((sum, l) => sum + (l.proposedAnnual ?? 0), 0);
  const baseCurrentSpending = statement.currentTotal ?? statement.baselineTotal ?? 0;
  const baseProposedSpending = statement.proposedTotal ?? baseCurrentSpending;
  const proposedYearOneSpending =
    baseProposedSpending + startedYearOneCost + subsidies.annualCostDelta;

  const durationYears = plan.kind === "omnibus" ? (plan.durationYears ?? OMNIBUS_YEARS) : 1;
  const escalation: SupplyEscalation =
    plan.kind === "omnibus" ? (plan.escalation ?? { mode: "none" }) : { mode: "none" };
  const econRate =
    statement.multiYearSchedule?.economicRateUsed ?? statement.economicEscalationRate ?? 0;
  const grantPreview = {
    periodStart: plan.periodStart,
    durationYears,
    escalation,
    baselineEconomicRate: econRate,
  };

  const years: OmnibusYearBalance[] = [];
  for (let yearIndex = 0; yearIndex < durationYears; yearIndex++) {
    const yearPeriodStart = plan.periodStart + yearIndex * TURNS_PER_YEAR;
    const baseYearSpend =
      statement.multiYearSchedule?.years[yearIndex]?.annualTotal ?? baseProposedSpending;
    const startedYearSpend = startedLines.reduce((sum, line) => {
      const yPct = escalatedSupplyPercent(
        line.proposedPercent ?? 100,
        grantPreview,
        yearPeriodStart,
        MAX_SUPPLY_PERCENT
      );
      return sum + ((line.baselineAnnual ?? 0) * yPct) / 100;
    }, 0);
    const spending = baseYearSpend + startedYearSpend + subsidies.annualCostDelta;
    const rev = revenue.proposedTotal;
    const fiscalYear =
      statement.multiYearSchedule?.years[yearIndex]?.fiscalYear ??
      (statement.fiscalYear !== null ? statement.fiscalYear + yearIndex : null);
    years.push({
      yearNumber: yearIndex + 1,
      fiscalYear,
      revenue: rev,
      spending,
      surplus: rev - spending,
    });
  }

  const fourYearRevenue = years.reduce((sum, y) => sum + y.revenue, 0);
  const fourYearSpending = years.reduce((sum, y) => sum + y.spending, 0);
  const fourYearBalance = fourYearRevenue - fourYearSpending;

  const baselineYearOneBalance = revenue.baselineTotal - baseCurrentSpending;
  const proposedYearOneBalance = revenue.proposedTotal - proposedYearOneSpending;

  return {
    revenue,
    subsidies,
    cancelledCount,
    cancelledYearOneSavings,
    startedCount: startedLines.length,
    startedYearOneCost,
    baselineYearOneSpending: baseCurrentSpending,
    proposedYearOneSpending,
    spendingDelta: proposedYearOneSpending - baseCurrentSpending,
    baselineYearOneBalance,
    proposedYearOneBalance,
    balanceDelta: proposedYearOneBalance - baselineYearOneBalance,
    years,
    durationYears,
    fourYearRevenue,
    fourYearSpending,
    fourYearBalance,
  };
}
