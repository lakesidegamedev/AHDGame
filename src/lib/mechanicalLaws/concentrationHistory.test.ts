import { describe, expect, it } from "vitest";
import { computeConcentrationSnapshots } from "./concentrationHistory";
import type { ControlRow, CrossHoldingRow, IndustryRow } from "./enforcementRules";

describe("computeConcentrationSnapshots", () => {
  it("computes direct HHI and cross-ownership MHHI including common corporate owners", () => {
    const rows: ControlRow[] = [
      { id: "umbrella", countryId: "US" },
      { id: "aldi", countryId: "US" },
      { id: "aldi-sub", countryId: "US", parentId: "aldi" },
      { id: "fink", countryId: "US" },
    ];
    const industry: IndustryRow[] = [
      { corpId: "aldi", countryId: "US", sectorType: "retail", revenue: 60 },
      { corpId: "aldi-sub", countryId: "US", sectorType: "retail", revenue: 10 },
      { corpId: "fink", countryId: "US", sectorType: "retail", revenue: 30 },
    ];
    const crossHoldings: CrossHoldingRow[] = [
      { holderCorpId: "umbrella", targetCorpId: "aldi", pct: 40 },
      { holderCorpId: "umbrella", targetCorpId: "fink", pct: 30 },
    ];

    const snaps = computeConcentrationSnapshots({ rows, industry, crossHoldings, turn: 672 });
    expect(snaps).toHaveLength(1);
    const retail = snaps[0];
    expect(retail.turn).toBe(672);
    expect(retail.countryId).toBe("US");
    expect(retail.sectorType).toBe("retail");
    // 70^2 + 30^2 = 4900 + 900 = 5800
    expect(retail.hhi).toBe(5800);
    // Common owner Umbrella adds 2 * 70 * 30 * sqrt(0.4 * 0.3) ~= 1455 -> MHHI ~ 7255
    expect(retail.mhhi).toBeGreaterThan(7200);
    expect(retail.mhhi).toBeLessThan(7300);
    expect(retail.top1SharePct).toBe(70);
    expect(retail.top3SharePct).toBe(100);
    expect(retail.topGroupRootId).toBe("aldi");
    expect(retail.groupCount).toBe(2);
  });

  it("uses the larger of direct and common ownership after capping the combined stakes", () => {
    const industry = ["unlinked", "first", "second", "other"].map((corpId) => ({
      corpId,
      countryId: "US",
      sectorType: "retail",
      revenue: 25,
    }));
    const [snapshot] = computeConcentrationSnapshots({
      rows: [],
      industry,
      crossHoldings: [
        ...[40, 35, 40].map((pct) => ({ holderCorpId: "outside", targetCorpId: "first", pct })),
        { holderCorpId: "outside", targetCorpId: "second", pct: 25 },
        { holderCorpId: "first", targetCorpId: "second", pct: 30 },
        { holderCorpId: "other", targetCorpId: "first", pct: 20 },
      ],
      turn: 708,
    });

    // Four equal groups. A 50% common weight beats 30% direct and a separate pair adds 20%.
    expect(snapshot).toMatchObject({ groupCount: 4, hhi: 2500, mhhi: 3375 });
  });

  it("equals direct HHI when there are no qualifying >=20% cross-holdings", () => {
    const rows: ControlRow[] = [
      { id: "a", countryId: "CA" },
      { id: "b", countryId: "CA" },
    ];
    const industry: IndustryRow[] = [
      { corpId: "a", countryId: "CA", sectorType: "energy", revenue: 50 },
      { corpId: "b", countryId: "CA", sectorType: "energy", revenue: 50 },
    ];

    const snaps = computeConcentrationSnapshots({ rows, industry, turn: 678 });
    expect(snaps[0].hhi).toBe(5000);
    expect(snaps[0].mhhi).toBe(5000);
  });
});
