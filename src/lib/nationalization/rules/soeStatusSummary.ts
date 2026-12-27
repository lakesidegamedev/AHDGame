/**
 * Pure reconciled SOE treasury summary and mandate switch preview helpers.
 * Zero DB, network, async, Date.now, Math.random, or environment access.
 */

export type SoeMandateMode =
  "commercial" | "price_controlled" | "employment_guaranteed" | "full_public_service";

export interface SoeStatusRowInput {
  corpId: string;
  corpName: string;
  sectorLabel: string;
  operatingProfit: number;
  treasuryBacking: number;
  remittance: number;
  capexBudget: number;
}

export interface SoeTreasurySummaryRow extends SoeStatusRowInput {
  /** Exact net cash effect on the national treasury: remittance - treasuryBacking. */
  netTreasuryImpact: number;
}

export interface SoeTreasurySummary {
  operatingProfitTotal: number;
  treasuryBackingTotal: number;
  remittanceTotal: number;
  /** Always equals remittanceTotal - treasuryBackingTotal. */
  netTreasuryImpact: number;
  capexBudgetTotal: number;
  rows: SoeTreasurySummaryRow[];
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function num(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Build a reconciled per-turn SOE treasury summary where every column total
 * equals the sum of its rows and netTreasuryImpact === remittanceTotal - treasuryBackingTotal.
 */
export function buildSoeTreasurySummary(rows: readonly SoeStatusRowInput[]): SoeTreasurySummary {
  const normalizedRows: SoeTreasurySummaryRow[] = rows.map((row) => {
    const operatingProfit = round2(num(row.operatingProfit));
    const treasuryBacking = round2(num(row.treasuryBacking));
    const remittance = round2(num(row.remittance));
    const capexBudget = round2(num(row.capexBudget));
    return {
      corpId: row.corpId,
      corpName: row.corpName,
      sectorLabel: row.sectorLabel,
      operatingProfit,
      treasuryBacking,
      remittance,
      capexBudget,
      netTreasuryImpact: round2(remittance - treasuryBacking),
    };
  });

  const operatingProfitTotal = round2(
    normalizedRows.reduce((sum, row) => sum + row.operatingProfit, 0)
  );
  const treasuryBackingTotal = round2(
    normalizedRows.reduce((sum, row) => sum + row.treasuryBacking, 0)
  );
  const remittanceTotal = round2(normalizedRows.reduce((sum, row) => sum + row.remittance, 0));
  const capexBudgetTotal = round2(normalizedRows.reduce((sum, row) => sum + row.capexBudget, 0));
  const netTreasuryImpact = round2(remittanceTotal - treasuryBackingTotal);

  return {
    operatingProfitTotal,
    treasuryBackingTotal,
    remittanceTotal,
    netTreasuryImpact,
    capexBudgetTotal,
    rows: normalizedRows,
  };
}

// Mirrors SOE_PRICE_CONTROL_PENALTY (-6pp) and SOE_EMPLOYMENT_GUARANTEE_PENALTY (-4pp)
// in src/lib/nationalization/constants.ts.
const MANDATE_PROFILE: Record<
  SoeMandateMode,
  {
    label: string;
    marginPenaltyPp: number;
    efficiencyPenaltyPp: number;
    publicServiceEffect: string;
    unemploymentEffect: string;
  }
> = {
  commercial: {
    label: "Commercial",
    marginPenaltyPp: 0,
    efficiencyPenaltyPp: 0,
    publicServiceEffect: "Standard public-service output (1.0x mandate multiplier).",
    unemploymentEffect: "No extra payroll obligation.",
  },
  price_controlled: {
    label: "Price controlled",
    marginPenaltyPp: -6,
    efficiencyPenaltyPp: -6,
    publicServiceEffect: "Stronger public-service output (1.5x mandate multiplier).",
    unemploymentEffect: "No extra payroll obligation.",
  },
  employment_guaranteed: {
    label: "Employment guaranteed",
    marginPenaltyPp: -4,
    efficiencyPenaltyPp: -4,
    publicServiceEffect: "Standard public-service output (1.0x mandate multiplier).",
    unemploymentEffect: "Actively lowers regional unemployment each turn.",
  },
  full_public_service: {
    label: "Full public service",
    marginPenaltyPp: -10,
    efficiencyPenaltyPp: -10,
    publicServiceEffect: "Stronger public-service output (1.5x mandate multiplier).",
    unemploymentEffect: "Actively lowers regional unemployment each turn.",
  },
};

export const SOE_MANDATE_LABELS: Record<SoeMandateMode, string> = {
  commercial: MANDATE_PROFILE.commercial.label,
  price_controlled: MANDATE_PROFILE.price_controlled.label,
  employment_guaranteed: MANDATE_PROFILE.employment_guaranteed.label,
  full_public_service: MANDATE_PROFILE.full_public_service.label,
};

export interface SoeMandateSwitchPreview {
  from: SoeMandateMode;
  to: SoeMandateMode;
  profitMarginDeltaPp: number;
  efficiencyDeltaPp: number;
  publicServiceEffect: string;
  unemploymentEffect: string;
  summary: string;
}

/**
 * Plain-English tradeoff preview when switching an SOE between mandates.
 * Positive margin/efficiency delta helps treasury profit; negative trades profit for public metrics.
 */
export function previewMandateSwitch(
  currentMandate: SoeMandateMode,
  nextMandate: SoeMandateMode
): SoeMandateSwitchPreview {
  const fromProfile = MANDATE_PROFILE[currentMandate];
  const toProfile = MANDATE_PROFILE[nextMandate];
  const profitMarginDeltaPp = round2(toProfile.marginPenaltyPp - fromProfile.marginPenaltyPp);
  const efficiencyDeltaPp = round2(toProfile.efficiencyPenaltyPp - fromProfile.efficiencyPenaltyPp);

  let summary: string;
  if (currentMandate === nextMandate) {
    summary = `Already operating under ${toProfile.label}. Margin and efficiency remain unchanged.`;
  } else if (profitMarginDeltaPp > 0) {
    summary = `Switching from ${fromProfile.label} to ${toProfile.label} lifts margin and efficiency by +${profitMarginDeltaPp}pp, boosting treasury remittance while easing public-service obligations.`;
  } else if (profitMarginDeltaPp < 0) {
    summary = `Switching from ${fromProfile.label} to ${toProfile.label} reduces margin and efficiency by ${profitMarginDeltaPp}pp to strengthen public-service delivery and/or employment protection.`;
  } else {
    summary = `Switching from ${fromProfile.label} to ${toProfile.label} keeps net margin unchanged while shifting which public metric receives support.`;
  }

  return {
    from: currentMandate,
    to: nextMandate,
    profitMarginDeltaPp,
    efficiencyDeltaPp,
    publicServiceEffect: toProfile.publicServiceEffect,
    unemploymentEffect: toProfile.unemploymentEffect,
    summary,
  };
}
