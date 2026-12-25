import {
  earmarkTotalLocal,
  type BillEarmarkRider,
} from "@/lib/appropriations/rules/earmarkRiders";

export type TaxBurdenCategory = "household" | "corporate" | "mixed" | "trade";

export interface CountryFiscalBaseline {
  gdp: number;
  annualRevenue: number;
  annualSpending: number;
  debtPrincipal: number;
  debtCeiling: number;
  population?: number | null;
}

export interface TaxRateProposalInput {
  id: string;
  label: string;
  taxKey?: string;
  currentRate: number;
  proposedRate: number;
  revenueDeltaPerPoint: number;
}

export interface SpendingChangeProposalInput {
  id: string;
  label: string;
  currentAnnualCost: number;
  proposedAnnualCost: number;
  currentAnnualRevenue?: number;
  proposedAnnualRevenue?: number;
}

export interface LiveFiscalImpactInput {
  baseline?: CountryFiscalBaseline | null;
  taxProposals?: readonly TaxRateProposalInput[];
  spendingProposals?: readonly SpendingChangeProposalInput[];
  earmarkRiders?: ReadonlyArray<Pick<BillEarmarkRider, "amountLocal">>;
}

export interface EffectiveTaxRateChange {
  id: string;
  label: string;
  currentRate: number;
  proposedRate: number;
  deltaPoints: number;
  annualRevenueDelta: number;
  burdenCategory: TaxBurdenCategory;
}

export type DebtCeilingStatus = "none" | "approaching" | "breach";

export interface LiveFiscalImpactPreview {
  hasChanges: boolean;
  annualRevenueDelta: number;
  annualSpendingDelta: number;
  earmarkTotalLocal: number;
  netSurplusDelta: number;
  currentSurplus: number | null;
  projectedSurplus: number | null;
  currentDeficitToGdpPct: number | null;
  projectedDeficitToGdpPct: number | null;
  revenueDeltaPctOfGdp: number | null;
  spendingDeltaPctOfGdp: number | null;
  netDeltaPctOfGdp: number | null;
  effectiveRateChanges: EffectiveTaxRateChange[];
  householdTaxBurdenDelta: number;
  corporateTaxBurdenDelta: number;
  perCapitaHouseholdDelta: number | null;
  projectedYearEndDebt: number | null;
  debtCeilingStatus: DebtCeilingStatus;
}

function finiteOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Classify who primarily bears a tax rate change using plain substring checks
 * (no regular expressions).
 */
export function classifyTaxBurdenCategory(taxKeyOrLabel: string): TaxBurdenCategory {
  const normalized = taxKeyOrLabel.toLowerCase();
  if (
    normalized.includes("corporate") ||
    normalized.includes("corporation") ||
    normalized.includes("bank") ||
    normalized.includes("carbon") ||
    normalized.includes("windfall") ||
    normalized.includes("land") ||
    normalized.includes("business")
  ) {
    return "corporate";
  }
  if (
    normalized.includes("tariff") ||
    normalized.includes("import") ||
    normalized.includes("customs")
  ) {
    return "trade";
  }
  if (
    normalized.includes("payroll") ||
    normalized.includes("sales") ||
    normalized.includes("vat") ||
    normalized.includes("excise") ||
    normalized.includes("stamp") ||
    normalized.includes("consumption")
  ) {
    return "mixed";
  }
  return "household";
}

export function calculateLiveFiscalImpactPreview(
  input: LiveFiscalImpactInput
): LiveFiscalImpactPreview {
  const baseline = input.baseline ?? null;
  const taxProposals = input.taxProposals ?? [];
  const spendingProposals = input.spendingProposals ?? [];

  let taxRevenueDelta = 0;
  let householdTaxBurdenDelta = 0;
  let corporateTaxBurdenDelta = 0;
  const effectiveRateChanges: EffectiveTaxRateChange[] = [];

  for (const proposal of taxProposals) {
    const currentRate = finiteOrZero(proposal.currentRate);
    const proposedRate = finiteOrZero(proposal.proposedRate);
    const deltaPoints = Math.round((proposedRate - currentRate) * 100) / 100;
    if (Math.abs(deltaPoints) < 1e-6) continue;

    const perPoint = finiteOrZero(proposal.revenueDeltaPerPoint);
    const annualRevenueDelta = deltaPoints * perPoint;
    const burdenCategory = classifyTaxBurdenCategory(`${proposal.taxKey ?? ""} ${proposal.label}`);

    taxRevenueDelta += annualRevenueDelta;
    if (burdenCategory === "household") {
      householdTaxBurdenDelta += annualRevenueDelta;
    } else if (burdenCategory === "corporate" || burdenCategory === "trade") {
      corporateTaxBurdenDelta += annualRevenueDelta;
    } else {
      // Payroll and consumption taxes split incidence across households and firms.
      householdTaxBurdenDelta += annualRevenueDelta * 0.5;
      corporateTaxBurdenDelta += annualRevenueDelta * 0.5;
    }

    effectiveRateChanges.push({
      id: proposal.id,
      label: proposal.label,
      currentRate,
      proposedRate,
      deltaPoints,
      annualRevenueDelta,
      burdenCategory,
    });
  }

  let policyRevenueDelta = 0;
  let annualSpendingDelta = 0;
  let hasSpendingChange = false;

  for (const item of spendingProposals) {
    const costDelta = finiteOrZero(item.proposedAnnualCost) - finiteOrZero(item.currentAnnualCost);
    const revDelta =
      finiteOrZero(item.proposedAnnualRevenue) - finiteOrZero(item.currentAnnualRevenue);
    if (Math.abs(costDelta) >= 1e-6 || Math.abs(revDelta) >= 1e-6) {
      hasSpendingChange = true;
    }
    annualSpendingDelta += costDelta;
    policyRevenueDelta += revDelta;
  }

  const earmarkSpending = earmarkTotalLocal(input.earmarkRiders);
  annualSpendingDelta += earmarkSpending;

  const annualRevenueDelta = taxRevenueDelta + policyRevenueDelta;
  const netSurplusDelta = annualRevenueDelta - annualSpendingDelta;
  const hasChanges =
    effectiveRateChanges.length > 0 ||
    hasSpendingChange ||
    earmarkSpending > 0 ||
    Math.abs(annualRevenueDelta) >= 1e-6 ||
    Math.abs(annualSpendingDelta) >= 1e-6;

  const gdp = baseline && Number.isFinite(baseline.gdp) && baseline.gdp > 0 ? baseline.gdp : 0;
  const currentSurplus =
    baseline && Number.isFinite(baseline.annualRevenue) && Number.isFinite(baseline.annualSpending)
      ? baseline.annualRevenue - baseline.annualSpending
      : null;
  const projectedSurplus = currentSurplus !== null ? currentSurplus + netSurplusDelta : null;

  const currentDeficitToGdpPct =
    currentSurplus !== null && gdp > 0 ? (currentSurplus / gdp) * 100 : null;
  const projectedDeficitToGdpPct =
    projectedSurplus !== null && gdp > 0 ? (projectedSurplus / gdp) * 100 : null;

  const revenueDeltaPctOfGdp = gdp > 0 ? (annualRevenueDelta / gdp) * 100 : null;
  const spendingDeltaPctOfGdp = gdp > 0 ? (annualSpendingDelta / gdp) * 100 : null;
  const netDeltaPctOfGdp = gdp > 0 ? (netSurplusDelta / gdp) * 100 : null;

  const population =
    baseline?.population && Number.isFinite(baseline.population) && baseline.population > 0
      ? baseline.population
      : null;
  const perCapitaHouseholdDelta =
    population !== null && Math.abs(householdTaxBurdenDelta) >= 1e-6
      ? householdTaxBurdenDelta / population
      : null;

  const projectedYearEndDebt =
    baseline && Number.isFinite(baseline.debtPrincipal) && projectedSurplus !== null
      ? Math.max(0, baseline.debtPrincipal - projectedSurplus)
      : null;

  let debtCeilingStatus: DebtCeilingStatus = "none";
  if (
    projectedYearEndDebt !== null &&
    baseline &&
    Number.isFinite(baseline.debtCeiling) &&
    baseline.debtCeiling > 0
  ) {
    if (projectedYearEndDebt > baseline.debtCeiling) {
      debtCeilingStatus = "breach";
    } else if (projectedYearEndDebt / baseline.debtCeiling >= 0.9) {
      debtCeilingStatus = "approaching";
    }
  }

  return {
    hasChanges,
    annualRevenueDelta,
    annualSpendingDelta,
    earmarkTotalLocal: earmarkSpending,
    netSurplusDelta,
    currentSurplus,
    projectedSurplus,
    currentDeficitToGdpPct,
    projectedDeficitToGdpPct,
    revenueDeltaPctOfGdp,
    spendingDeltaPctOfGdp,
    netDeltaPctOfGdp,
    effectiveRateChanges,
    householdTaxBurdenDelta,
    corporateTaxBurdenDelta,
    perCapitaHouseholdDelta,
    projectedYearEndDebt,
    debtCeilingStatus,
  };
}

export interface LegacyModalRowLike {
  legislationTypeId: string;
  policyOptionId: string;
  proposedRate?: number;
}

export interface LegacyModalLawTypeLike {
  _id: string;
  name: string;
  policyOptions?: ReadonlyArray<{ id: string }>;
  estimates?: ReadonlyArray<{ level: number; cost: number; revenue: number; net: number }>;
  taxSliderEstimate?: {
    currentRate: number;
    revenueDeltaPerPoint: number;
  };
}

export function buildLegacyModalFiscalPreview(input: {
  baseline: CountryFiscalBaseline | null;
  rows: readonly LegacyModalRowLike[];
  legislationTypes: readonly LegacyModalLawTypeLike[];
  currentPolicies: Readonly<Record<string, number>>;
}): LiveFiscalImpactPreview {
  const taxProposals: TaxRateProposalInput[] = [];
  const spendingProposals: SpendingChangeProposalInput[] = [];

  for (const row of input.rows) {
    if (!row.legislationTypeId) continue;
    const lt = input.legislationTypes.find((candidate) => candidate._id === row.legislationTypeId);
    if (!lt) continue;

    if (lt.taxSliderEstimate && typeof row.proposedRate === "number") {
      taxProposals.push({
        id: lt._id,
        label: lt.name,
        taxKey: lt._id,
        currentRate: lt.taxSliderEstimate.currentRate,
        proposedRate: row.proposedRate,
        revenueDeltaPerPoint: lt.taxSliderEstimate.revenueDeltaPerPoint,
      });
      continue;
    }

    const currentIndex = input.currentPolicies[row.legislationTypeId];
    const proposedIndex = (lt.policyOptions ?? []).findIndex((o) => o.id === row.policyOptionId);
    if (
      lt.estimates?.length &&
      currentIndex !== undefined &&
      proposedIndex >= 0 &&
      proposedIndex < lt.estimates.length
    ) {
      const currentEstimate = lt.estimates[currentIndex];
      const proposedEstimate = lt.estimates[proposedIndex];
      if (currentEstimate && proposedEstimate) {
        spendingProposals.push({
          id: lt._id,
          label: lt.name,
          currentAnnualCost: currentEstimate.cost,
          proposedAnnualCost: proposedEstimate.cost,
          currentAnnualRevenue: currentEstimate.revenue,
          proposedAnnualRevenue: proposedEstimate.revenue,
        });
      }
    }
  }

  return calculateLiveFiscalImpactPreview({
    baseline: input.baseline,
    taxProposals,
    spendingProposals,
  });
}
