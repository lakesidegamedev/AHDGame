import { describe, expect, it } from "vitest";
import type { OverviewCounts } from "@/lib/country/overviewCounts";
import { buildCountryAdvisories } from "./countryAdvisories";

const calmCounts: OverviewCounts = {
  parties: 4,
  politicians: 50,
  activeElections: 0,
  upcomingElections: 2,
  bills: 3,
  regions: 50,
  primeRate: 4.0,
  budgetBalancePctGdp: -1.2,
  activeReferendums: 0,
  coldWarDefcon: 4,
};

describe("buildCountryAdvisories", () => {
  it("returns no advisories in a calm, healthy state", () => {
    const items = buildCountryAdvisories({
      countryId: "US",
      counts: calmCounts,
      approval: 54.2,
      activePresidentElection: null,
    });
    expect(items).toEqual([]);
  });

  it("handles null counts and null approval safely", () => {
    expect(
      buildCountryAdvisories({
        countryId: "UK",
        counts: null,
        approval: null,
      })
    ).toEqual([]);
  });

  it("emits DEFCON error signal at DEFCON 2 or lower", () => {
    const items = buildCountryAdvisories({
      countryId: "US",
      counts: { ...calmCounts, coldWarDefcon: 2 },
      approval: 50,
    });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("cold-war-defcon");
    expect(items[0].tone).toBe("error");
    expect(items[0].href).toBe("/country/us/executive?tab=foreign");
  });

  it("emits non-blocking fiscal deficit advisory at -3.0% GDP or deeper", () => {
    const atThreshold = buildCountryAdvisories({
      countryId: "DE",
      counts: { ...calmCounts, budgetBalancePctGdp: -3.0 },
      approval: 48,
    });
    expect(atThreshold).toHaveLength(1);
    expect(atThreshold[0].summary).toContain("-3.0% of GDP");
    expect(atThreshold[0].detail).toContain("Raise taxes");
    expect(atThreshold[0].href).toBe("/country/de/budget");

    const aboveThreshold = buildCountryAdvisories({
      countryId: "DE",
      counts: { ...calmCounts, budgetBalancePctGdp: -2.9 },
      approval: 48,
    });
    expect(aboveThreshold).toEqual([]);
  });

  it("emits low approval, live elections, presidential race, and referendum signals", () => {
    const items = buildCountryAdvisories({
      countryId: "US",
      counts: { ...calmCounts, activeElections: 3, activeReferendums: 1 },
      approval: 36.4,
      activePresidentElection: { id: "el-1", seatId: "seat-pres", status: "active" },
    });
    const ids = items.map((item) => item.id);
    expect(ids).toEqual([
      "presidential-election",
      "active-elections",
      "low-approval",
      "active-referendums",
    ]);
    expect(items[0].href).toBe("/elections/seat-pres");
    expect(items[2].summary).toContain("36.4%");
  });

  it("ignores upcoming presidential election when voting is not live", () => {
    const items = buildCountryAdvisories({
      countryId: "US",
      counts: calmCounts,
      approval: 50,
      activePresidentElection: { id: "el-1", status: "upcoming" },
    });
    expect(items).toEqual([]);
  });
});
