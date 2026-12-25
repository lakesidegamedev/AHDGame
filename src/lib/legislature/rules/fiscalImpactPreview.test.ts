import { describe, expect, it } from "vitest";
import {
  calculateLiveFiscalImpactPreview,
  classifyTaxBurdenCategory,
  type CountryFiscalBaseline,
} from "./fiscalImpactPreview";

const BASELINE: CountryFiscalBaseline = {
  gdp: 20_000_000_000_000,
  annualRevenue: 4_000_000_000_000,
  annualSpending: 4_500_000_000_000,
  debtPrincipal: 25_000_000_000_000,
  debtCeiling: 26_000_000_000_000,
  population: 330_000_000,
};

describe("classifyTaxBurdenCategory", () => {
  it("classifies household, corporate, mixed, and trade taxes cleanly", () => {
    expect(classifyTaxBurdenCategory("incomeTaxHigh")).toBe("household");
    expect(classifyTaxBurdenCategory("Capital Gains Tax")).toBe("household");
    expect(classifyTaxBurdenCategory("domesticCorporateTax")).toBe("corporate");
    expect(classifyTaxBurdenCategory("Bank Levy")).toBe("corporate");
    expect(classifyTaxBurdenCategory("Carbon Tax")).toBe("corporate");
    expect(classifyTaxBurdenCategory("payrollTax")).toBe("mixed");
    expect(classifyTaxBurdenCategory("Sales Tax / VAT")).toBe("mixed");
    expect(classifyTaxBurdenCategory("Import Tariffs")).toBe("trade");
  });
});

describe("calculateLiveFiscalImpactPreview", () => {
  it("computes revenue delta, surplus shift, and household vs corporate burden for tax proposals", () => {
    const preview = calculateLiveFiscalImpactPreview({
      baseline: BASELINE,
      taxProposals: [
        {
          id: "income",
          label: "Income Tax",
          taxKey: "incomeTax",
          currentRate: 22,
          proposedRate: 25, // +3pp -> +300B household
          revenueDeltaPerPoint: 100_000_000_000,
        },
        {
          id: "corp",
          label: "Corporate Tax",
          taxKey: "domesticCorporateTax",
          currentRate: 21,
          proposedRate: 19, // -2pp -> -100B corporate
          revenueDeltaPerPoint: 50_000_000_000,
        },
        {
          id: "payroll",
          label: "Payroll Tax",
          taxKey: "payrollTax",
          currentRate: 12,
          proposedRate: 14, // +2pp -> +80B split 40B household / 40B corporate
          revenueDeltaPerPoint: 40_000_000_000,
        },
      ],
    });

    expect(preview.hasChanges).toBe(true);
    expect(preview.annualRevenueDelta).toBe(280_000_000_000);
    expect(preview.annualSpendingDelta).toBe(0);
    expect(preview.netSurplusDelta).toBe(280_000_000_000);
    expect(preview.currentSurplus).toBe(-500_000_000_000);
    expect(preview.projectedSurplus).toBe(-220_000_000_000);
    expect(preview.currentDeficitToGdpPct).toBeCloseTo(-2.5);
    expect(preview.projectedDeficitToGdpPct).toBeCloseTo(-1.1);
    expect(preview.revenueDeltaPctOfGdp).toBeCloseTo(1.4);
    expect(preview.householdTaxBurdenDelta).toBe(340_000_000_000);
    expect(preview.corporateTaxBurdenDelta).toBe(-60_000_000_000);
    expect(preview.perCapitaHouseholdDelta).toBeCloseTo(340_000_000_000 / 330_000_000);
    expect(preview.effectiveRateChanges).toHaveLength(3);
    expect(preview.debtCeilingStatus).toBe("approaching");
  });

  it("flags debt ceiling breaches when spending increases widen the deficit past the ceiling", () => {
    const preview = calculateLiveFiscalImpactPreview({
      baseline: BASELINE,
      spendingProposals: [
        {
          id: "infra",
          label: "National Infrastructure",
          currentAnnualCost: 200_000_000_000,
          proposedAnnualCost: 1_000_000_000_000, // +800B spending -> -1.3T deficit -> 26.3T debt > 26T ceiling
        },
      ],
    });

    expect(preview.hasChanges).toBe(true);
    expect(preview.annualSpendingDelta).toBe(800_000_000_000);
    expect(preview.netSurplusDelta).toBe(-800_000_000_000);
    expect(preview.projectedSurplus).toBe(-1_300_000_000_000);
    expect(preview.projectedYearEndDebt).toBe(26_300_000_000_000);
    expect(preview.debtCeilingStatus).toBe("breach");
  });

  it("handles budget appropriations reductions and reports hasChanges=false when no values move", () => {
    const idle = calculateLiveFiscalImpactPreview({
      baseline: BASELINE,
      taxProposals: [
        {
          id: "income",
          label: "Income Tax",
          currentRate: 22,
          proposedRate: 22,
          revenueDeltaPerPoint: 100_000_000_000,
        },
      ],
    });
    expect(idle.hasChanges).toBe(false);

    const cut = calculateLiveFiscalImpactPreview({
      baseline: BASELINE,
      spendingProposals: [
        {
          id: "health",
          label: "Health",
          currentAnnualCost: 600_000_000_000,
          proposedAnnualCost: 450_000_000_000,
        },
      ],
    });
    expect(cut.hasChanges).toBe(true);
    expect(cut.annualSpendingDelta).toBe(-150_000_000_000);
    expect(cut.netSurplusDelta).toBe(150_000_000_000);
    expect(cut.projectedSurplus).toBe(-350_000_000_000);
  });

  it("still computes direct tax and spending deltas cleanly when baseline budget snapshot is absent", () => {
    const preview = calculateLiveFiscalImpactPreview({
      baseline: null,
      taxProposals: [
        {
          id: "vat",
          label: "VAT",
          currentRate: 20,
          proposedRate: 21,
          revenueDeltaPerPoint: 10_000_000_000,
        },
      ],
    });
    expect(preview.hasChanges).toBe(true);
    expect(preview.annualRevenueDelta).toBe(10_000_000_000);
    expect(preview.currentSurplus).toBeNull();
    expect(preview.projectedSurplus).toBeNull();
    expect(preview.debtCeilingStatus).toBe("none");
  });

  it("includes regional earmark riders in spending delta and net surplus delta", () => {
    const preview = calculateLiveFiscalImpactPreview({
      baseline: BASELINE,
      earmarkRiders: [
        { amountLocal: 100_000_000_000 },
        { amountLocal: 50_000_000_000 },
      ],
    });
    expect(preview.hasChanges).toBe(true);
    expect(preview.earmarkTotalLocal).toBe(150_000_000_000);
    expect(preview.annualSpendingDelta).toBe(150_000_000_000);
    expect(preview.netSurplusDelta).toBe(-150_000_000_000);
    expect(preview.projectedSurplus).toBe(-650_000_000_000);
  });
});
