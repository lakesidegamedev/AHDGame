/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { DemographicsAndTurnoutTab } from "./StatePageTabsDemographicsAndTurnout";
import type { SerializedStateDemographics, Layer1Config } from "./StatePageTabsTypes";

const popPayload = {
  population: 5000000,
  houseDistricts: 6,
  ages: { male: Array(101).fill(4), female: Array(101).fill(4) },
  populationMetrics: {
    populationGrowth: 0.2,
    medianAge: 40,
    sexRatio: 50,
    dependencyRatio: 0.5,
    realizedMigrationRate: 0.1,
  },
  censusSeatChange: null,
};

describe("DemographicsAndTurnoutTab empty-state", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => popPayload } as Response)
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("still renders the live population panel when census/polling data is absent", async () => {
    render(
      <DemographicsAndTurnoutTab
        stateId="XX"
        demographics={null}
        censusData={null}
        turnoutData={null}
        countryId="US"
      />
    );
    // Live cohort data is a separate layer from census/polling demographics —
    // it must still surface even when the latter is unconfigured.
    await waitFor(() => expect(screen.getByText(/Live population/i)).toBeTruthy());
    // The empty-state note clarifies it is the census/polling layer that's absent.
    expect(screen.getByText("No census or polling data")).toBeTruthy();
  });
});

describe("DemographicsAndTurnoutTab electorate dossier", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => popPayload } as Response)
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("renders the electorate dossier from the bucket profile", async () => {
    render(
      <DemographicsAndTurnoutTab
        stateId="PA"
        demographics={
          {
            _id: "PA",
            stateId: "PA",
            cachedEconomicLean: 1.2,
            cachedSocialLean: -0.8,
            categoryWeights: {},
            groups: { g1: { population: 100, economicLean: 1.2, socialLean: -0.8, turnout: 62 } },
            lastUpdated: null,
          } as unknown as SerializedStateDemographics
        }
        censusData={{ race: { white: 60, black: 40 } } as unknown as Layer1Config}
        turnoutData={null}
        countryId="US"
        bucketProfile={[
          {
            dim: "race",
            dimLabel: "Background",
            buckets: [
              {
                id: "race:white",
                label: "White voters",
                sharePct: 60,
                economicLean: 1.2,
                socialLean: -0.8,
                turnout: 62,
                legislativePriorities: {
                  primary: {
                    lawTypeId: "us.housing.public.primary",
                    lawName: "Public Housing and Rent Act",
                    policyOptionId: "l2",
                    policyOptionName: "Targeted Subsidies",
                  },
                  secondary: [
                    {
                      lawTypeId: "us.health.care.primary",
                      lawName: "Healthcare Access Act",
                      policyOptionId: "l2",
                      policyOptionName: "Public Option",
                    },
                    {
                      lawTypeId: "us.labor.wages.primary",
                      lawName: "Minimum Wage Act",
                      policyOptionId: "l2",
                      policyOptionName: "Indexed Minimum",
                    },
                    {
                      lawTypeId: "us.tax.income.primary",
                      lawName: "Federal Income Tax Act",
                      policyOptionId: "l2",
                      policyOptionName: "Progressive Brackets",
                    },
                  ],
                },
              },
              {
                id: "race:black",
                label: "Black voters",
                sharePct: 40,
                economicLean: -2.1,
                socialLean: -1.4,
                turnout: 55,
              },
            ],
          },
        ]}
        regionParties={[
          {
            partyId: "1",
            name: "Democratic",
            abbreviation: "DEM",
            color: "#3b82f6",
            economicPosition: -3,
            socialPosition: -3,
          },
          {
            partyId: "2",
            name: "Republican",
            abbreviation: "GOP",
            color: "#ef4444",
            economicPosition: 3,
            socialPosition: 3,
          },
        ]}
      />
    );
    await waitFor(() => expect(screen.getByText(/Electorate breakdown/)).toBeTruthy());
    expect(screen.getByText("Median Voter Lean")).toBeTruthy();
    expect(screen.getByText("Center Right")).toBeTruthy();
    expect(screen.queryByText(/Econ \+1\.2/)).toBeNull();
    expect(screen.queryByText(/Soc -0\.8/)).toBeNull();
    // Bucket labels, not archetype names — the roster row and the dossier heading.
    expect(screen.getAllByText("White voters").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Black voters").length).toBeGreaterThan(0);
    expect(screen.queryByText("Test Group")).toBeNull();
    // Legislative priorities and voter group details render without numeric leans or party projections.
    const prioritiesPanel = screen.getByRole("region", { name: "Legislative priorities" });
    expect(within(prioritiesPanel).getByText("Public Housing and Rent Act")).toBeTruthy();
    expect(within(prioritiesPanel).getByText("Desired level: Targeted Subsidies")).toBeTruthy();
    expect(
      screen.getByText("Run a poll to uncover this group's economic and social views.")
    ).toBeTruthy();
    expect(screen.queryByText("State projection")).toBeNull();
    expect(screen.queryByText("Leaning toward")).toBeNull();
    expect(screen.queryByText("Economic lean")).toBeNull();
    expect(screen.queryByText("Social lean")).toBeNull();
    expect(screen.queryByText(/Econ:/)).toBeNull();
    expect(screen.queryByText("Party match")).toBeNull();
    expect(screen.queryByRole("button", { name: "analyst" })).toBeNull();
  });

  it("says there is no breakdown yet when the region has no Layer-1 substrate", async () => {
    // The archetype roster used to fill this slot. It described a projection of
    // the electorate, so where there is no substrate the honest answer is that
    // there is nothing to show, not a different set of numbers.
    render(
      <DemographicsAndTurnoutTab
        stateId="PA"
        demographics={
          {
            _id: "PA",
            stateId: "PA",
            cachedEconomicLean: 1.2,
            cachedSocialLean: -0.8,
            categoryWeights: {},
            groups: { g1: { population: 100, economicLean: 1.2, socialLean: -0.8, turnout: 62 } },
            lastUpdated: null,
          } as unknown as SerializedStateDemographics
        }
        censusData={{ race: { white: 60, black: 40 } } as unknown as Layer1Config}
        turnoutData={null}
        countryId="US"
        bucketProfile={null}
      />
    );
    await waitFor(() =>
      expect(screen.getByText(/No electorate breakdown for this region yet/)).toBeTruthy()
    );
    expect(screen.queryByText("Test Group")).toBeNull();
    expect(screen.queryByText("Polling Groups")).toBeNull();
  });
});
