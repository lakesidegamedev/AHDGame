import { describe, expect, it } from "vitest";
import type { MomentumMapResponse } from "@/lib/map/momentumService";
import {
  deriveMomentumMapView,
  MOMENTUM_ACTIVE_REGION_FILL,
  MOMENTUM_EMPTY_REGION_FILL,
  momentumRankingValues,
  toMomentumPolygonData,
} from "./momentumMapModel";

const SAMPLE_RESPONSE: MomentumMapResponse = {
  countryId: "US",
  types: [
    { type: "senate", label: "Senate", isNational: false },
    { type: "president", label: "President", isNational: true },
  ],
  parties: [
    { id: "1", name: "Democratic Party", abbr: "DEM", color: "#3B82F6" },
    { id: "2", name: "Republican Party", abbr: "REP", color: "#EF4444" },
  ],
  races: [
    {
      key: "r-oh",
      electionId: "r-oh",
      electionType: "senate",
      raceLabel: "Ohio Senate",
      regionId: "OH",
      regionLabel: "Ohio",
      stage: "general",
      isPrimary: false,
      isNational: false,
      primaryPartyId: null,
      primaryPartyName: null,
      classNum: 1,
      cycle: 4,
      bars: [
        {
          id: "c1",
          name: "Alice",
          partyId: "1",
          partyAbbr: "DEM",
          color: "#3B82F6",
          support: 64,
          momentum: 14,
        },
        {
          id: "c2",
          name: "Bob",
          partyId: "2",
          partyAbbr: "REP",
          color: "#EF4444",
          support: 38,
          momentum: -12,
        },
      ],
    },
    {
      key: "r-pa:1",
      electionId: "r-pa",
      electionType: "senate",
      raceLabel: "Pennsylvania Senate (DEM Primary)",
      regionId: "PA",
      regionLabel: "Pennsylvania",
      stage: "primary",
      isPrimary: true,
      isNational: false,
      primaryPartyId: "1",
      primaryPartyName: "Democratic Party",
      classNum: 1,
      cycle: 4,
      bars: [
        {
          id: "c3",
          name: "Carol",
          partyId: "1",
          partyAbbr: "DEM",
          color: "#3B82F6",
          support: 75,
          momentum: 25,
        },
      ],
    },
    {
      key: "r-pres",
      electionId: "r-pres",
      electionType: "president",
      raceLabel: "President",
      regionId: "US",
      regionLabel: "United States",
      stage: "general",
      isPrimary: false,
      isNational: true,
      primaryPartyId: null,
      primaryPartyName: null,
      classNum: null,
      cycle: 4,
      bars: [
        {
          id: "p1",
          name: "Pres A",
          partyId: "1",
          partyAbbr: "DEM",
          color: "#3B82F6",
          support: 58,
          momentum: 8,
        },
      ],
    },
  ],
};

describe("momentumMapModel", () => {
  it("filters by electionType and stage and prepares regional bar data + muted polygon fills", () => {
    const derived = deriveMomentumMapView(
      SAMPLE_RESPONSE,
      { electionType: "senate", stage: "all", partyId: "" },
      [
        { id: "OH", name: "Ohio" },
        { id: "PA", name: "Pennsylvania" },
        { id: "TX", name: "Texas" },
      ]
    );

    expect(derived.barData.OH?.bars).toHaveLength(2);
    expect(derived.barData.PA?.bars).toHaveLength(1);
    expect(derived.barData.TX).toBeUndefined();
    expect(derived.scaleMax).toBe(25);
    expect(derived.regionCells.OH?.tooltip).toEqual([
      "Ohio Senate",
      "Stage: General",
      "Alice (DEM): +14.0 (Support 64)",
      "Bob (REP): -12.0 (Support 38)",
    ]);

    const polygons = toMomentumPolygonData(derived.regionCells, derived.barData);
    expect(polygons.OH.color).toBe(MOMENTUM_ACTIVE_REGION_FILL);
    expect(polygons.TX.color).toBe(MOMENTUM_EMPTY_REGION_FILL);
    expect(momentumRankingValues(derived.regionCells)).toEqual({ OH: 14, PA: 25 });
  });

  it("moves national elections like President into nationalRaces", () => {
    const derived = deriveMomentumMapView(
      SAMPLE_RESPONSE,
      { electionType: "president", stage: "all", partyId: "" },
      [{ id: "OH", name: "Ohio" }]
    );

    expect(Object.keys(derived.barData)).toHaveLength(0);
    expect(derived.nationalRaces).toHaveLength(1);
    expect(derived.nationalRaces[0].raceLabel).toBe("President");
  });
});
