import { describe, expect, it } from "vitest";
import { buildSupplyStatement, projectSupplyStatement } from "./statement";
import {
  buildOmnibusFiscalSummary,
  projectOmnibusRevenue,
  projectOmnibusSubsidies,
  startedProgramStatementLines,
  type OmnibusFiscalContext,
} from "./fiscalPackage";

const baseFiscalContext: OmnibusFiscalContext = {
  revenue: {
    gdp: 30_000_000_000_000,
    eraYear: 2027,
    countryId: "US",
    currencyCode: "USD",
    incomeTaxShares: { low: 0.1, middle: 0.4, high: 0.5 },
    taxBases: {
      taxableIncome: 10_000_000_000_000,
      domesticCorporateProfits: 2_000_000_000_000,
      foreignCorporateProfits: 500_000_000_000,
      wagesAndSalaries: 10_000_000_000_000,
      importValue: 5_000_000_000_000,
      taxableSales: 15_000_000_000_000,
    },
    currentRates: {
      incomeTaxLow: 10,
      incomeTaxMiddle: 20,
      incomeTaxHigh: 30,
      capitalGainsTaxLow: 10,
      capitalGainsTaxMiddle: 20,
      capitalGainsTaxHigh: 30,
      domesticCorporateTax: 20,
      foreignCorporateTax: 20,
      payrollTax: 15,
      salesTax: 0,
      tariffs: 0,
      exciseDuty: 0,
      carbonTax: 0,
      resourceWindfallTax: 0,
      digitalServicesTax: 0,
      stampDuty: 0,
      bankLevy: 0,
      estateTax: 0,
      wealthTax: 0,
    },
    levers: [
      {
        taxType: "incomeTaxHigh",
        label: "High Income Tax",
        group: "Personal Income & Capital",
        currentRate: 30,
        minRate: 0,
        maxRate: 60,
        step: 1,
        baseAmount: 4_000_000_000_000,
        currentRevenue: 1_200_000_000_000,
        affectsBudgetReceipts: true,
      },
      {
        taxType: "capitalGainsTaxHigh",
        label: "Top-Bracket Capital Gains Tax",
        group: "Personal Income & Capital",
        currentRate: 30,
        minRate: 0,
        maxRate: 55,
        step: 1,
        baseAmount: 1_000_000_000_000,
        currentRevenue: 300_000_000_000,
        affectsBudgetReceipts: true,
      },
      {
        taxType: "domesticCorporateTax",
        label: "Domestic Corporate Tax",
        group: "Corporate & Sectoral",
        currentRate: 20,
        minRate: 0,
        maxRate: 60,
        step: 1,
        baseAmount: 2_000_000_000_000,
        currentRevenue: 400_000_000_000,
        affectsBudgetReceipts: true,
      },
    ],
    nonTaxReceipts: {
      lawRevenue: 50_000_000_000,
      healthcareIncome: 0,
      other: 300_000_000_000,
    },
    currentTotalRevenue: 4_750_000_000_000,
  },
  subsidies: {
    marginBonusAt100Pp: 7.5,
    currentTotalAnnualCost: 0,
    economyWide: {
      scopeType: "economy_wide",
      label: "Whole Economy Blanket Subsidy",
      currentActive: false,
      currentDomesticOnly: false,
      currentPercent: 0,
      annualCostAt100All: 500_000_000_000,
      annualCostAt100Domestic: 350_000_000_000,
      qualifyingSectorsAll: 100,
      qualifyingSectorsDomestic: 70,
    },
    sectors: [
      {
        scopeType: "sector",
        targetSectorType: "manufacturing",
        label: "Manufacturing",
        currentActive: false,
        currentDomesticOnly: false,
        currentPercent: 0,
        annualCostAt100All: 100_000_000_000,
        annualCostAt100Domestic: 60_000_000_000,
        qualifyingSectorsAll: 20,
        qualifyingSectorsDomestic: 12,
      },
    ],
  },
  availablePrograms: [
    {
      programId: "us.new.spaceProgram",
      title: "Deep Space Exploration Act",
      domain: "Education, Science & Skills",
      description: "Funds national space launch and orbital research.",
      levels: [
        {
          level: 2,
          name: "Orbital Research",
          description: "Sustained national space program.",
          annualCost: 200_000_000_000,
          bonuses: [
            {
              metricId: "education.research",
              metricLabel: "Scientific Research",
              domain: "Education, Science & Skills",
              kind: "politicalPoints",
              baseValue: 25,
              unit: "pts",
              higherIsBetter: true,
            },
          ],
        },
      ],
    },
  ],
  previousOmnibus: null,
};

describe("omnibus fiscal package pure rules", () => {
  it("projects tax changes accurately and enforces the 40%-of-GDP Laffer cap", () => {
    // Raising High Income Tax from 30% -> 40% on $4T ordinary high-bracket base adds +$400B,
    // and raising Top-Bracket Capital Gains from 30% -> 40% on $1T CG base adds +$100B = +$500B total.
    const raised = projectOmnibusRevenue(baseFiscalContext.revenue, [
      { taxType: "incomeTaxHigh", rate: 40 },
      { taxType: "capitalGainsTaxHigh", rate: 40 },
    ]);
    expect(raised.delta).toBeCloseTo(500_000_000_000, 0);
    expect(raised.proposedCapReduction).toBe(0);

    // Extreme rates across all bases trip the 40% GDP Laffer knee ($12T on $30T GDP).
    const extreme = projectOmnibusRevenue(baseFiscalContext.revenue, [
      { taxType: "incomeTaxLow", rate: 60 },
      { taxType: "incomeTaxMiddle", rate: 60 },
      { taxType: "incomeTaxHigh", rate: 60 },
      { taxType: "capitalGainsTaxHigh", rate: 55 },
      { taxType: "salesTax", rate: 30 },
      { taxType: "payrollTax", rate: 30 },
    ]);
    expect(extreme.proposedTaxLike).toBeGreaterThan(12_000_000_000_000);
    expect(extreme.proposedCapReduction).toBeGreaterThan(0);
  });

  it("prices whole-economy vs domestic-only subsidies and per-sector intensity", () => {
    const allEconomy = projectOmnibusSubsidies(baseFiscalContext.subsidies, [
      { scopeType: "economy_wide", domesticOnly: false, percent: 100 },
    ]);
    expect(allEconomy.proposedTotalAnnualCost).toBe(500_000_000_000);
    expect(allEconomy.economyWide.proposedMarginBonusPp).toBeCloseTo(7.5, 4);

    const domesticOnly = projectOmnibusSubsidies(baseFiscalContext.subsidies, [
      { scopeType: "economy_wide", domesticOnly: true, percent: 150 },
      {
        scopeType: "sector",
        targetSectorType: "manufacturing",
        domesticOnly: true,
        percent: 200,
      },
    ]);
    // 350B * 1.5 + 60B * 2 = 525B + 120B = 645B
    expect(domesticOnly.proposedTotalAnnualCost).toBe(645_000_000_000);
    expect(domesticOnly.sectors[0].proposedMarginBonusPp).toBeCloseTo(15, 4);
  });

  it("reconciles spending, cancelled programs, started programs, subsidies, revenue, and surplus/deficit", () => {
    const baseStatement = buildSupplyStatement({
      book: {
        basis: "national-budget",
        baselineTotal: 6_000_000_000_000,
        lines: [
          {
            id: "prog-a",
            programId: "prog-a",
            title: "Program A",
            category: "Defense",
            kind: "annual",
            source: "program",
            baselineAnnual: 1_000_000_000_000,
            fixed: false,
          },
          {
            id: "prog-b",
            programId: "prog-b",
            title: "Program B",
            category: "Education",
            kind: "annual",
            source: "program",
            baselineAnnual: 2_000_000_000_000,
            fixed: false,
          },
          {
            id: "debt",
            programId: null,
            title: "Debt Interest",
            category: "Debt",
            kind: "standing",
            source: "obligation",
            baselineAnnual: 3_000_000_000_000,
            fixed: true,
          },
        ],
      },
      currencyCode: "USD",
      fiscalYear: 2028,
      turn: 10,
      startTurn: 1,
      fiscalStart: 40,
    });

    const plan = {
      kind: "omnibus" as const,
      durationYears: 4,
      periodStart: 40,
      escalation: { mode: "none" as const },
      lines: [{ programId: "prog-b", percent: 50 }], // -1T
      cancelledPrograms: ["prog-a"], // -1T (completely repealed)
      startedPrograms: [{ programId: "us.new.spaceProgram", level: 2 as const, percent: 100 }], // +200B
      subsidyChanges: [
        {
          scopeType: "sector" as const,
          targetSectorType: "manufacturing" as const,
          domesticOnly: true,
          percent: 100,
        },
      ], // +60B
      taxChanges: [
        { taxType: "incomeTaxHigh" as const, rate: 40 }, // +400B ordinary
        { taxType: "capitalGainsTaxHigh" as const, rate: 40 }, // +100B capital gains -> +500B total
      ],
    };

    const projected = projectSupplyStatement(baseStatement, plan);
    expect(projected.lines.find((l) => l.programId === "prog-a")?.cancelled).toBe(true);
    expect(projected.lines.find((l) => l.programId === "prog-a")?.proposedAnnual).toBe(0);

    const summary = buildOmnibusFiscalSummary({
      statement: projected,
      plan,
      fiscalContext: baseFiscalContext,
    });

    // Baseline spending = 6.0T, baseline revenue = 4.75T -> baseline deficit = -1.25T.
    expect(summary.baselineYearOneBalance).toBeCloseTo(-1_250_000_000_000, 0);
    // Proposed spending = 0 (prog-a cancelled) + 1.0T (prog-b @50%) + 3.0T (debt) + 200B (new) + 60B (subsidy) = 4.26T.
    expect(summary.proposedYearOneSpending).toBeCloseTo(4_260_000_000_000, 0);
    // Proposed revenue = 4.75T + 500B = 5.25T -> Year 1 SURPLUS = +990B!
    expect(summary.revenue.proposedTotal).toBeCloseTo(5_250_000_000_000, 0);
    expect(summary.proposedYearOneBalance).toBeCloseTo(990_000_000_000, 0);
    // Four-year balance = 4 * 990B = +3.96T.
    expect(summary.fourYearBalance).toBeCloseTo(3_960_000_000_000, 0);

    const startedLines = startedProgramStatementLines(
      baseFiscalContext.availablePrograms,
      plan.startedPrograms
    );
    expect(startedLines).toHaveLength(1);
    expect(startedLines[0].bonuses?.[0].baseValue).toBe(25);
  });
});
