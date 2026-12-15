/**
 * Pure pocketbook, appropriations-lapse, tax-burden, retail-stress, and
 * class-differentiated political accountability rules.
 */

export interface PoliticalEconomyApprovalModifier {
  id: string;
  label: string;
  effect: number;
  category: "fiscal" | "economic" | "governance";
}

export type AccountabilityCohort = "workers" | "consumers" | "retirees" | "owners";
export type AccountabilityChannel =
  "unemployment" | "realWages" | "retailStress" | "pensions" | "corporateTax";

const COHORT_EXPOSURE: Record<AccountabilityCohort, Record<AccountabilityChannel, number>> = {
  workers: {
    unemployment: 1.5,
    realWages: 1.4,
    retailStress: 1.0,
    pensions: 0.7,
    corporateTax: 0.3,
  },
  consumers: {
    unemployment: 0.9,
    realWages: 1.1,
    retailStress: 1.6,
    pensions: 0.8,
    corporateTax: 0.4,
  },
  retirees: {
    unemployment: 0.3,
    realWages: 0.5,
    retailStress: 1.3,
    pensions: 1.8,
    corporateTax: 0.5,
  },
  owners: {
    unemployment: 0.5,
    realWages: 0.4,
    retailStress: 0.7,
    pensions: 0.4,
    corporateTax: 1.7,
  },
};

/** Class-differentiated exposure weight so distinct voter cohorts feel different policies. */
export function cohortExposureWeight(
  cohort: AccountabilityCohort,
  channel: AccountabilityChannel
): number {
  return COHORT_EXPOSURE[cohort][channel];
}

/**
 * Approval penalty for active appropriations lapse or shutdown.
 * Shutdowns carry immediate and escalating public backlash (-5 to -10 pts).
 */
export function computeShutdownApprovalModifier(input: {
  supplyStatus: string | undefined;
  turnsInLapse?: number;
}): PoliticalEconomyApprovalModifier | null {
  const status = input.supplyStatus;
  if (!status || status === "funded" || status === "inactive") return null;
  const turns = Math.max(1, Math.trunc(input.turnsInLapse ?? 1));
  if (status === "shutdown") {
    const effect = -Math.min(10, Math.round((5 + Math.max(0, turns - 1) * 0.75) * 10) / 10);
    return {
      id: "appropriations_shutdown",
      label: "Government shutdown",
      effect,
      category: "governance",
    };
  }
  if (status === "partial" || status === "continuation") {
    const effect = -Math.min(4, Math.round((1.5 + Math.max(0, turns - 1) * 0.25) * 10) / 10);
    return {
      id: "appropriations_partial_lapse",
      label: "Partial budget lapse",
      effect,
      category: "governance",
    };
  }
  return null;
}

/**
 * Approval penalty for punitive household tax wedges (effective income+payroll withholding
 * above 28% or consumption/sales tax above 12%). Captures the political cost of a 60% income tax.
 */
export function computeTaxBurdenApprovalModifier(input: {
  effectiveHouseholdTaxRate: number;
  salesTaxRatePct: number;
}): PoliticalEconomyApprovalModifier | null {
  const effPct = Number.isFinite(input.effectiveHouseholdTaxRate)
    ? Math.max(0, input.effectiveHouseholdTaxRate * 100)
    : 0;
  const salesPct = Number.isFinite(input.salesTaxRatePct) ? Math.max(0, input.salesTaxRatePct) : 0;

  const incomeExcess = Math.max(0, effPct - 28);
  const salesExcess = Math.max(0, salesPct - 12);
  if (incomeExcess <= 0 && salesExcess <= 0) return null;

  const penalty = Math.min(10, Math.round((incomeExcess * 0.35 + salesExcess * 0.25) * 10) / 10);
  if (penalty < 0.5) return null;
  return {
    id: "punitive_household_tax_burden",
    label: "Heavy household tax burden",
    effect: -penalty,
    category: "fiscal",
  };
}

/**
 * Approval penalty for Retail V2 consumer stockouts and elevated shelf price markups.
 */
export function computeRetailStressApprovalModifier(input: {
  stockoutRate: number;
  retailCostOfLivingIndex: number;
  shortageKeptShare?: number;
}): PoliticalEconomyApprovalModifier | null {
  const stockout = Number.isFinite(input.stockoutRate)
    ? Math.max(0, Math.min(1, input.stockoutRate))
    : 0;
  const col = Number.isFinite(input.retailCostOfLivingIndex) ? input.retailCostOfLivingIndex : 100;
  const rationing = Number.isFinite(input.shortageKeptShare)
    ? Math.max(0, Math.min(1, input.shortageKeptShare ?? 0))
    : 0;

  const stockoutPenalty = stockout > 0.12 ? (stockout - 0.12) * 18 : 0;
  const colPenalty = col > 115 ? (col - 115) * 0.12 : 0;
  const rationingPenalty = rationing > 0.15 ? (rationing - 0.15) * 10 : 0;
  const total = Math.min(
    8,
    Math.round((stockoutPenalty + colPenalty + rationingPenalty) * 10) / 10
  );
  if (total < 0.5) return null;
  return {
    id: "retail_consumer_stress",
    label: stockout >= 0.2 ? "Severe retail shortages" : "High retail living costs",
    effect: -total,
    category: "economic",
  };
}

/**
 * Computes crisis intensity signal (0..100) for Retail V2 consumer shortages.
 * Threshold >= 25 sustained triggers `emergent-consumer-shortage`.
 */
export function computeConsumerShortageGap(input: {
  stockoutRate: number;
  shortageKeptShare: number;
  retailCostOfLivingIndex: number;
}): number {
  const stockout = Number.isFinite(input.stockoutRate) ? Math.max(0, input.stockoutRate) : 0;
  const rationing = Number.isFinite(input.shortageKeptShare)
    ? Math.max(0, input.shortageKeptShare)
    : 0;
  const colExcess = Number.isFinite(input.retailCostOfLivingIndex)
    ? Math.max(0, input.retailCostOfLivingIndex - 115)
    : 0;
  return Math.round(Math.min(100, stockout * 90 + rationing * 40 + colExcess * 0.8) * 100) / 100;
}

/**
 * Computes crisis intensity signal for appropriations lapse/shutdown:
 * 0 when funded, 0.5 when partial/continuation, 1.5 during full shutdown.
 */
export function computeAppropriationsLapseSignal(supplyStatus: string | undefined): number {
  if (supplyStatus === "shutdown") return 1.5;
  if (supplyStatus === "partial" || supplyStatus === "continuation") return 0.5;
  return 0;
}
