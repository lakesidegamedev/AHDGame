/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EconomyOutlookClient } from "./EconomyOutlookClient";
import { getEconomyIdentity } from "@/lib/constants/economyIdentity";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/hooks/useGameEvents", () => ({ useGameEvents: () => {} }));
vi.mock("@/hooks/useWorldFlags", () => ({
  useWorldFlags: () => ({
    loaded: true,
    failed: false,
    preset: "1991",
    eurozoneEnabled: false,
    currentYear: 1995,
    startingYear: 1991,
    incomeBandIndexByCountry: {},
    incomeStartVintages: {},
    resetSystemVersions: { metrics: "v1", legislation: "v1", cabinet: "v1", demographics: "v1" },
    resetV2Countries: [],
  }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("EconomyOutlookClient", () => {
  it("renders WhyThisMoved, DenseSection State ownership concentration, and Sector mix", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          countryId: "US",
          currencyCode: "USD",
          currentTurn: 42,
          pulse: {
            gdpMillions: 6_000_000,
            gdpPerCapita: 24_000,
            gdpGrowth: { value: 2.8, history: [] },
            inflation: { value: 3.1, target: 2.0, history: [] },
            primeRate: { value: 4.5, heldTurns: 5, neutral: 5.0, history: [] },
            credit: {
              rating: "AAA",
              debtToGdpRatio: 55,
              debtTrajectory: "stable",
              primaryBalancePct: 0.4,
              stabilisingPrimaryBalancePct: 0.2,
              debtPathBasisPct: 4.5,
            },
          },
          realEconomy: {
            wageGrowth: 2.2,
            tradeGrowth: 1.4,
            householdPriceIndex: 1.04,
            unemployment: { value: 5.1, trend: -0.2 },
            medianIncome: { value: 35_000, trend: 1.1 },
            realMedianIncome: 33_654,
            population: 250_000_000,
          },
          markets: {
            chairName: "A. Greenspan",
            stockMarketCap: 4_000_000_000_000,
            exchangeName: "NYSE",
            forexRate: 1.0,
            surplus: -100_000_000_000,
            deficitToGdp: -1.6,
          },
          sectorMix: [
            {
              type: "energy",
              label: "Energy",
              totalMarketAnchor: 50_000_000,
              ownedPercent: 60,
              largestState: { stateId: "TX", stateName: "Texas" },
              avgGrowth: 3.2,
            },
          ],
          stateOwnership: {
            concentration: 28,
            status: {
              tier: "elevated",
              label: "Elevated",
              note: "State firms earn a noticeable share of revenue.",
            },
          },
          debt: null,
          plannedEconomy: null,
          currentYear: 1995,
          commandEconomyEnabled: false,
        }),
      }))
    );

    render(<EconomyOutlookClient countryId="US" identity={getEconomyIdentity("US")} />);

    expect(await screen.findByText("Why the economy moved")).toBeTruthy();
    expect(screen.getByText("+2.8%")).toBeTruthy();
    expect(screen.getByText("Business output")).toBeTruthy();
    expect(screen.getByText("State ownership concentration")).toBeTruthy();
    expect(screen.getByText("28%")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /About state ownership concentration/i })
    ).toBeTruthy();
    expect(screen.getByText("Sector mix")).toBeTruthy();
    expect(screen.getByRole("button", { name: /About sector mix/i })).toBeTruthy();
  });
});
