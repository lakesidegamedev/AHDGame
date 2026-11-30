import { describe, expect, it } from "vitest";
import {
  PUBLIC_HEALTHCARE_PHARMA_SHARE,
  PUBLIC_HEALTHCARE_SERVICES_SHARE,
  UNINSURED_PRIVATE_UTILIZATION,
  computeHealthcareCoverageDemand,
  privateHealthcareAccessFactor,
} from "./healthcareCoverageRules";

describe("healthcareCoverageRules", () => {
  it("scales private healthcare utilization with insurance coverage", () => {
    expect(privateHealthcareAccessFactor(0)).toBeCloseTo(1, 10);
    expect(privateHealthcareAccessFactor(20)).toBeCloseTo(
      1 - 0.2 * (1 - UNINSURED_PRIVATE_UTILIZATION),
      10
    );
    expect(privateHealthcareAccessFactor(20)).toBeLessThan(privateHealthcareAccessFactor(5));
  });

  it("combines federal and state healthcare budgets into state healthcare_services and pharma demand", () => {
    const result = computeHealthcareCoverageDemand({
      federalBudgets: [
        { countryId: "US", federalHealthcareAnnualAnchor: 480_000, effectiveScale: 0.1 },
      ],
      states: [
        {
          stateId: "US_TX",
          countryId: "US",
          population: 30_000_000,
          uninsuredRatePct: 18,
          stateHealthcareAnnualAnchor: 96_000,
        },
        {
          stateId: "US_MA",
          countryId: "US",
          population: 7_000_000,
          uninsuredRatePct: 3,
          stateHealthcareAnnualAnchor: 48_000,
        },
      ],
      turnsPerYear: 48,
    });

    const usLines = result.publicLinesByCountry.get("US") ?? [];
    const txServices = usLines.find(
      (l) => l.commodity === "healthcare_services" && l.book === "state:US_TX"
    );
    const maServices = usLines.find(
      (l) => l.commodity === "healthcare_services" && l.book === "state:US_MA"
    );
    const pharma = usLines.find((l) => l.commodity === "pharmaceuticals" && l.book === "world");

    // Per-turn federal scaled = 1,000; state TX scaled = 200; state MA scaled = 100 -> total 1,300.
    const totalServices = (txServices?.amountLocal ?? 0) + (maServices?.amountLocal ?? 0);
    expect(totalServices).toBeCloseTo(1300 * PUBLIC_HEALTHCARE_SERVICES_SHARE, 6);
    expect(pharma?.amountLocal ?? 0).toBeCloseTo(1300 * PUBLIC_HEALTHCARE_PHARMA_SHARE, 6);

    // TX gets both larger pop and higher uninsured need weighting per capita.
    const txRow = result.byState.find((r) => r.stateId === "US_TX")!;
    const maRow = result.byState.find((r) => r.stateId === "US_MA")!;
    expect(txRow.federalCoveragePerTurnAnchor / 30_000_000).toBeGreaterThan(
      maRow.federalCoveragePerTurnAnchor / 7_000_000
    );
    expect(txRow.stateCoveragePerTurnAnchor).toBeCloseTo(200, 6);
    expect(maRow.stateCoveragePerTurnAnchor).toBeCloseTo(100, 6);
    expect(result.privateAccessFactorByState.get("US_MA")!).toBeGreaterThan(
      result.privateAccessFactorByState.get("US_TX")!
    );
  });

  it("raises a state's healthcare_services demand when the state increases its own healthcare budget", () => {
    const run = (stateHealthcareAnnualAnchor: number) =>
      computeHealthcareCoverageDemand({
        federalBudgets: [
          { countryId: "US", federalHealthcareAnnualAnchor: 240_000, effectiveScale: 0.1 },
        ],
        states: [
          {
            stateId: "US_NY",
            countryId: "US",
            population: 20_000_000,
            uninsuredRatePct: 12,
            stateHealthcareAnnualAnchor,
          },
        ],
        turnsPerYear: 48,
      })
        .publicLinesByCountry.get("US")!
        .find((l) => l.commodity === "healthcare_services")!.amountLocal;

    expect(run(240_000)).toBeGreaterThan(run(48_000));
  });
});
