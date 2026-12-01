import { describe, expect, it } from "vitest";
import {
  getNationalBudgetSeedConfigsForPreset,
  getInitialNationalBudgetsForPreset,
} from "@/lib/seeds/reference/budgets";
import { getUaSeedConfig } from "@/lib/countries/ukr/data/uaSeed";
import { getBlrSeedConfig } from "@/lib/countries/blr/data/blrSeed";
import { getBalSeedConfig } from "@/lib/countries/bal/data/balSeed";
import { ruStateMetrics } from "./ruStateMetrics";
import { getRegionMetricPresets, applyMetricPresetToMetrics } from "@/lib/seeds/metricPresets";
import { buildColdWarEconomicSnapshot } from "./coldWarEconomicSnapshot";
import { buildAuthoredColdWarEconomicSnapshot } from "./coldWarAuthoredEconomicSnapshot";

describe.each([
  ["1953-default", 1_400_000_000_000, 200_100_000],
  ["1979-default", 2_184_500_000_000, 260_800_000],
] as const)("%s economic snapshot", (preset, nationalGdp, expectedPopulation) => {
  const budgets = getNationalBudgetSeedConfigsForPreset(preset);
  const national = getInitialNationalBudgetsForPreset(preset);
  const price = (id: string) =>
    national.find((row) => row.countryId === id)!.economicFactors.householdPriceIndex!;
  const details = {
    RU: {
      metrics: ruStateMetrics.map((row) => {
        const overlay = getRegionMetricPresets("RU", String(row._id), preset);
        return {
          ...(overlay ? applyMetricPresetToMetrics(row, overlay) : row),
          lastUpdated: new Date(0),
        };
      }),
      householdPriceIndex: price("RU"),
    },
    UKR: {
      metrics: getUaSeedConfig(preset).metrics.map((metric) => ({
        ...metric,
        lastUpdated: new Date(0),
      })),
      householdPriceIndex: price("UKR"),
    },
    BLR: {
      metrics: getBlrSeedConfig(preset).metrics.map((metric) => ({
        ...metric,
        lastUpdated: new Date(0),
      })),
      householdPriceIndex: price("BLR"),
    },
    BAL: {
      metrics: getBalSeedConfig(preset).metrics.map((metric) => ({
        ...metric,
        lastUpdated: new Date(0),
      })),
      householdPriceIndex: price("BAL"),
    },
  };
  const snapshot = buildAuthoredColdWarEconomicSnapshot(preset);
  it("keeps reconciled source GDP in the shared SUR denomination", () => {
    expect(snapshot.currencyCode).toBe("SUR");
    expect(snapshot.sourceBudgets.map((budget) => budget.currencyCode)).toEqual([
      "SUR",
      "SUR",
      "SUR",
      "SUR",
    ]);
    expect(snapshot.nationalGdp).toBe(nationalGdp);
    expect(snapshot.regions.reduce((sum, region) => sum + region.gdp, 0) * 1_000_000).toBeCloseTo(
      nationalGdp,
      -2
    );
    expect(snapshot.population).toBe(expectedPopulation);
  });
  it("retains separate source fiscal data without inventing debt or policy conversion", () => {
    for (const budget of snapshot.sourceBudgets) {
      expect(budget).toEqual(budgets.find((entry) => entry.countryId === budget.countryId));
    }
    expect(
      new Set(snapshot.sourceBudgets.map((budget) => budget.debt.interestRate)).size
    ).toBeGreaterThan(1);
    expect(snapshot.sourceDetails).toEqual(details);
    expect(buildAuthoredColdWarEconomicSnapshot(preset)).toEqual(snapshot);
    expect(Object.values(snapshot.sourceDetails).map((source) => source.metrics.length)).toEqual([
      14, 6, 6, 3,
    ]);
    expect(
      Object.values(snapshot.sourceDetails).every((source) => source.householdPriceIndex > 0)
    ).toBe(true);
  });
  it("rejects missing and incompatible source budgets", () => {
    expect(() =>
      buildColdWarEconomicSnapshot(
        preset,
        budgets.filter((budget) => budget.countryId !== "UKR"),
        details
      )
    ).toThrow(/UKR/);
    expect(() =>
      buildColdWarEconomicSnapshot(
        preset,
        budgets.map((budget) =>
          budget.countryId === "UKR" ? { ...budget, currencyCode: "USD" } : budget
        ),
        details
      )
    ).toThrow(/UKR/);
  });
});
