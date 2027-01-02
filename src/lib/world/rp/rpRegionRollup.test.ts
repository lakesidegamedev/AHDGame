import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ExtractableResource } from "@/lib/constants/commodities";
import type { State } from "@/lib/db/types/state";
import type { StateDemographics } from "@/lib/db/types/demographics";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { StateRegistrationPool } from "@/lib/db/types/stateRegistrationPool";
import type { StateResourceCapacityEntry } from "@/lib/seeds/reference/stateResourceCapacity";
import {
  RP_ACTIVE_COUNTRIES,
  RP_ADJACENCY_MAP,
  RP_CAPITAL_STATES,
  RP_DEMOTED_TO_BACKGROUND,
  RP_MACRO_REGIONS,
  isRpActiveCountry,
  isRpBackgroundCountry,
  isRpDemotedCountry,
  isRpMode,
  isRpRegionId,
  rpRegionIdForSource,
  rpRegionsForCountry,
} from "./rpModeManifest";
import {
  type AnyStateMetricDoc,
  rankDistinctResourcesInState,
  rollupBaselinesForRp,
  rollupDemographicsForRp,
  rollupMetricsForRp,
  rollupPartyOrgForRp,
  rollupRegistrationPoolsForRp,
  rollupResourceCapacityForRp,
  rollupStatesForRp,
  scaleRpOpeningProfile,
} from "./rpRegionRollup";

function makeState(
  overrides: Partial<State> & { _id: string; countryId: State["countryId"] }
): State {
  return {
    name: overrides._id,
    population: 1_000_000,
    gdp: 50_000,
    houseDistricts: 5,
    stateSenateSeats: 20,
    region: "Test",
    ...overrides,
  };
}

describe("rpModeManifest", () => {
  it("has zero runtime value imports (client-safe leaf)", () => {
    const source = readFileSync(path.join(__dirname, "rpModeManifest.ts"), "utf8");
    const importLines = source.split(/\r?\n/).filter((line) => /^\s*import\s+/.test(line));
    for (const line of importLines) {
      expect(line).toMatch(/^\s*import\s+type\s+/);
    }
  });

  it("defines 20 active nations, 3 demoted nations, and 28 macro-regions", () => {
    expect(RP_ACTIVE_COUNTRIES).toHaveLength(20);
    expect(RP_DEMOTED_TO_BACKGROUND).toEqual(["CA", "PL", "SE"]);
    const allRegions = Object.values(RP_MACRO_REGIONS).flat();
    expect(allRegions).toHaveLength(28);
    expect(new Set(allRegions.map((r) => r.id)).size).toBe(28);
    for (const cc of RP_ACTIVE_COUNTRIES) {
      expect(isRpActiveCountry(cc)).toBe(true);
      expect(RP_CAPITAL_STATES[cc]).toBeDefined();
      expect(isRpRegionId(RP_CAPITAL_STATES[cc])).toBe(true);
      expect(rpRegionsForCountry(cc).length).toBeGreaterThanOrEqual(1);
    }
    for (const cc of RP_DEMOTED_TO_BACKGROUND) {
      expect(isRpDemotedCountry(cc)).toBe(true);
      expect(isRpActiveCountry(cc)).toBe(false);
    }
  });

  it("has symmetric adjacency across all 28 macro-regions", () => {
    const allRegionIds = Object.values(RP_MACRO_REGIONS)
      .flat()
      .map((r) => r.id);
    for (const id of allRegionIds) {
      const neighbors = RP_ADJACENCY_MAP[id];
      expect(neighbors, `Missing adjacency entry for ${id}`).toBeDefined();
      for (const neighbor of neighbors) {
        expect(RP_ADJACENCY_MAP[neighbor]).toContain(id);
      }
    }
  });

  it("resolves helpers cleanly for full and rp modes", () => {
    expect(isRpMode("rp")).toBe(true);
    expect(isRpMode("full")).toBe(false);
    expect(isRpBackgroundCountry("2027-default", "CA", "rp")).toBe(true);
    expect(isRpBackgroundCountry("2027-default", "PL", "rp")).toBe(true);
    expect(isRpBackgroundCountry("2027-default", "SE", "rp")).toBe(true);
    expect(isRpBackgroundCountry("2027-default", "IE", "rp")).toBe(true);
    expect(isRpBackgroundCountry("2027-default", "US", "rp")).toBe(false);
    expect(isRpBackgroundCountry("2027-default", "CA", "full")).toBe(false);
    expect(isRpBackgroundCountry("2019-default", "CA", "rp")).toBe(false);
    expect(rpRegionIdForSource("US", "NY")).toBe("US_NE");
    expect(rpRegionIdForSource("US", "TX")).toBe("US_S");
    expect(rpRegionIdForSource("CN", "DB")).toBe("CN_NOR");
    expect(rpRegionIdForSource("RU", "FEA")).toBe("RU_SIB");
    expect(rpRegionIdForSource("MX", "ANY_STATE")).toBe("MX_ALL");
    expect(rpRegionIdForSource("ZA", "ANY_PROV")).toBe("ZA_ALL");
    expect(rpRegionIdForSource("CA", "ON")).toBeNull();
  });
});

describe("rpRegionRollup", () => {
  it("conserves population, GDP, seats, and merges specializations by GDP weight", () => {
    const sources: State[] = [
      makeState({
        _id: "DB",
        countryId: "CN",
        population: 99_500_000,
        gdp: 5_500_000,
        houseDistricts: 120,
        stateSenateSeats: 10,
        sectorSpecializations: { primary: "extraction", secondary: "energy" },
      }),
      makeState({
        _id: "HB",
        countryId: "CN",
        population: 135_000_000,
        gdp: 18_000_000,
        houseDistricts: 200,
        stateSenateSeats: 20,
        sectorSpecializations: { primary: "manufacturing", secondary: "technology" },
      }),
      makeState({
        _id: "HD",
        countryId: "CN",
        population: 385_000_000,
        gdp: 42_000_000,
        houseDistricts: 400,
        stateSenateSeats: 30,
        sectorSpecializations: { primary: "financial", secondary: "manufacturing" },
      }),
    ];

    const rolled = rollupStatesForRp("CN", sources);
    expect(rolled.map((s) => s._id)).toEqual(["CN_NOR", "CN_EAS"]);
    expect(rolled.reduce((sum, s) => sum + s.population, 0)).toBe(
      sources.reduce((sum, s) => sum + s.population, 0)
    );
    expect(rolled.reduce((sum, s) => sum + s.gdp, 0)).toBe(
      sources.reduce((sum, s) => sum + s.gdp, 0)
    );
    expect(rolled.reduce((sum, s) => sum + s.houseDistricts, 0)).toBe(720);
    expect(rolled.reduce((sum, s) => sum + s.stateSenateSeats, 0)).toBe(60);
    expect(rolled[0].sectorSpecializations).toEqual({
      primary: "manufacturing",
      secondary: "technology",
    });
  });

  it("conserves 100% of every extractable resource across member states", () => {
    const capMap: Record<string, StateResourceCapacityEntry> = {
      "US:TX": { countryId: "US", resources: { oil: 450_000, natural_gas: 2_250_000 } },
      "US:LA": { countryId: "US", resources: { oil: 52_500, natural_gas: 375_000 } },
      "US:PA": { countryId: "US", resources: { natural_gas: 1_200_000, coal: 120_000 } },
      "US:ME": { countryId: "US", resources: { timber: 60_000 } },
      "US:MN": { countryId: "US", resources: { iron: 675_000, timber: 37_500 } },
      "US:AK": { countryId: "US", resources: { oil: 225_000, rare_earth: 3_000 } },
      "CA:AB": { countryId: "CA", resources: { oil: 999_999 } },
    };

    const rolled = rollupResourceCapacityForRp("US", capMap);
    expect(Object.keys(rolled).sort()).toEqual(["US:US_MW", "US:US_NE", "US:US_S", "US:US_W"]);
    expect(rolled["US:US_S"].resources).toEqual({ oil: 502_500, natural_gas: 2_625_000 });
    expect(rolled["US:US_NE"].resources).toEqual({
      natural_gas: 1_200_000,
      coal: 120_000,
      timber: 60_000,
    });
    expect(rolled["US:US_MW"].resources).toEqual({ iron: 675_000, timber: 37_500 });
    expect(rolled["US:US_W"].resources).toEqual({ oil: 225_000, rare_earth: 3_000 });

    const resourceSum = (map: Record<string, StateResourceCapacityEntry>, cc: string) => {
      const totals: Partial<Record<ExtractableResource, number>> = {};
      for (const entry of Object.values(map)) {
        if (entry.countryId !== cc) continue;
        for (const [r, val] of Object.entries(entry.resources) as [ExtractableResource, number][]) {
          totals[r] = (totals[r] ?? 0) + val;
        }
      }
      return totals;
    };
    expect(resourceSum(rolled, "US")).toEqual(resourceSum(capMap, "US"));
  });

  it("rolls up metrics, baselines, demographics, partyOrg, and registration pools by population", () => {
    const popByState = { NY: 20, ME: 5 };
    const now = new Date("2027-01-01T00:00:00Z");

    const metrics = rollupMetricsForRp<AnyStateMetricDoc>(
      "US",
      [
        {
          _id: "NY",
          countryId: "US",
          economic: { unemploymentRate: { value: 5 }, medianIncome: { value: 80 } } as never,
          population: { growthRate: { value: 1 } } as never,
          lastUpdated: now,
        },
        {
          _id: "ME",
          countryId: "US",
          economic: { unemploymentRate: { value: 10 }, medianIncome: { value: 60 } } as never,
          population: { growthRate: { value: 0 } } as never,
          lastUpdated: now,
        },
      ],
      popByState
    );
    expect(metrics).toHaveLength(1);
    expect(metrics[0]._id).toBe("US_NE");
    expect(metrics[0].economic.unemploymentRate.value).toBe(6);
    expect(metrics[0].economic.medianIncome.value).toBe(76);

    const baselines = rollupBaselinesForRp(
      "US",
      [
        { _id: "NY", baselines: { economic: { gdpGrowth: 50 } } },
        { _id: "ME", baselines: { economic: { gdpGrowth: 40 } } },
      ],
      popByState
    );
    expect(baselines[0].baselines.economic.gdpGrowth).toBe(48);

    const demos: StateDemographics[] = [
      {
        _id: "NY",
        countryId: "US",
        categoryWeights: { race: 60, age: 40 },
        cachedEconomicLean: -20,
        lastUpdated: now,
      },
      {
        _id: "ME",
        countryId: "US",
        categoryWeights: { race: 50, age: 50 },
        cachedEconomicLean: 5,
        lastUpdated: now,
      },
    ];
    const rolledDemos = rollupDemographicsForRp("US", demos, popByState);
    expect(rolledDemos[0]._id).toBe("US_NE");
    expect(rolledDemos[0].categoryWeights.race).toBeCloseTo(58, 3);
    expect(rolledDemos[0].categoryWeights.age).toBeCloseTo(42, 3);
    expect(rolledDemos[0].cachedEconomicLean).toBe(-15);

    const orgs: StatePartyOrg[] = [
      {
        _id: "US_NY_DEM",
        countryId: "US",
        stateId: "NY",
        partyId: "DEM",
        organization: 60,
        chairId: null,
        viceChairId: null,
        treasurerId: null,
        treasury: 1000,
        stateTaxRate: 5,
        politicalStrength: 10,
        hasPresence: true,
        registration: 50,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: "US_ME_DEM",
        countryId: "US",
        stateId: "ME",
        partyId: "DEM",
        organization: 35,
        chairId: null,
        viceChairId: null,
        treasurerId: null,
        treasury: 250,
        stateTaxRate: 5,
        politicalStrength: 5,
        hasPresence: false,
        registration: 25,
        createdAt: now,
        updatedAt: now,
      },
    ];
    const rolledOrgs = rollupPartyOrgForRp("US", orgs, popByState);
    expect(rolledOrgs).toHaveLength(1);
    expect(rolledOrgs[0]._id).toBe("US_NE_DEM");
    expect(rolledOrgs[0].stateId).toBe("US_NE");
    expect(rolledOrgs[0].organization).toBe(55);
    expect(rolledOrgs[0].registration).toBe(45);
    expect(rolledOrgs[0].treasury).toBe(1250);
    expect(rolledOrgs[0].politicalStrength).toBe(15);
    expect(rolledOrgs[0].hasPresence).toBe(true);

    const pools: StateRegistrationPool[] = [
      {
        _id: "US_NY",
        countryId: "US",
        stateId: "NY",
        independent: 20,
        unregistered: 10,
        lastUpdatedTurn: 3,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: "US_ME",
        countryId: "US",
        stateId: "ME",
        independent: 40,
        unregistered: 20,
        lastUpdatedTurn: 1,
        createdAt: now,
        updatedAt: now,
      },
    ];
    const rolledPools = rollupRegistrationPoolsForRp("US", pools, popByState);
    expect(rolledPools[0]._id).toBe("US_US_NE");
    expect(rolledPools[0].independent).toBe(24);
    expect(rolledPools[0].unregistered).toBe(12);
    expect(rolledPools[0].lastUpdatedTurn).toBe(3);
  });

  it("guards missing timestamps when rolling up party orgs, demographics, and registration pools", () => {
    const popByState = { NY: 20_000_000, ME: 1_000_000 };
    const updated = new Date("2027-01-01T12:00:00Z");

    const rolledOrgs = rollupPartyOrgForRp(
      "US",
      [
        {
          _id: "US_NY_DEM",
          countryId: "US",
          stateId: "NY",
          partyId: "DEM",
          organization: 50,
          chairId: null,
          viceChairId: null,
          treasurerId: null,
          treasury: 100,
          stateTaxRate: 5,
          politicalStrength: 10,
          hasPresence: true,
          updatedAt: updated,
        } as StatePartyOrg,
        {
          _id: "US_ME_DEM",
          countryId: "US",
          stateId: "ME",
          partyId: "DEM",
          organization: 30,
          chairId: null,
          viceChairId: null,
          treasurerId: null,
          treasury: 50,
          stateTaxRate: 5,
          politicalStrength: 5,
          hasPresence: true,
        } as StatePartyOrg,
      ],
      popByState
    );
    expect(rolledOrgs).toHaveLength(1);
    expect(rolledOrgs[0].updatedAt).toEqual(updated);
    expect(rolledOrgs[0].createdAt).toEqual(updated);

    const rolledDemos = rollupDemographicsForRp(
      "US",
      [
        {
          _id: "NY",
          countryId: "US",
          categoryWeights: { urban: 80, rural: 20 },
        } as unknown as StateDemographics,
      ],
      popByState
    );
    expect(rolledDemos).toHaveLength(1);
    expect(rolledDemos[0].lastUpdated).toBeInstanceOf(Date);
    expect(Number.isNaN(rolledDemos[0].lastUpdated.getTime())).toBe(false);

    const rolledPools = rollupRegistrationPoolsForRp(
      "US",
      [
        {
          _id: "US_NY",
          countryId: "US",
          stateId: "NY",
          independent: 20,
          unregistered: 10,
        } as StateRegistrationPool,
      ],
      popByState
    );
    expect(rolledPools).toHaveLength(1);
    expect(rolledPools[0].lastUpdatedTurn).toBe(0);
    expect(rolledPools[0].updatedAt).toBeInstanceOf(Date);
    expect(rolledPools[0].createdAt).toEqual(rolledPools[0].updatedAt);
  });

  it("scales opening profiles to conserve plants across fewer regions", () => {
    const usScaled = scaleRpOpeningProfile(
      { sectorCount: 6, plantsPerSector: 4, startingCapitalAnchor: 12_000_000 },
      4
    );
    expect(usScaled).toEqual({
      sectorCount: 4,
      plantsPerSector: 6,
      startingCapitalAnchor: 12_000_000,
    });

    const deScaled = scaleRpOpeningProfile(
      { sectorCount: 4, plantsPerSector: 3, startingCapitalAnchor: 6_000_000 },
      1
    );
    expect(deScaled).toEqual({
      sectorCount: 1,
      plantsPerSector: 12,
      startingCapitalAnchor: 6_000_000,
    });
  });

  it("ranks distinct positive resources descending by unit capacity", () => {
    expect(
      rankDistinctResourcesInState({
        timber: 50_000,
        oil: 200_000,
        coal: 0,
        iron: 200_000,
        natural_gas: -10,
        rare_earth: 5_000,
      })
    ).toEqual(["iron", "oil", "timber", "rare_earth"]);
    expect(rankDistinctResourcesInState(undefined)).toEqual([]);
  });

  it("dilutes minor-party registration over the full macro-region population", () => {
    const rolled = rollupPartyOrgForRp(
      "US",
      [
        {
          _id: "US_ME_GREEN",
          countryId: "US",
          stateId: "ME",
          partyId: "GREEN",
          organization: 20,
          chairId: null,
          viceChairId: null,
          treasurerId: null,
          treasury: 100,
          stateTaxRate: 5,
          politicalStrength: 10,
          hasPresence: true,
          registration: 10,
          registrationShare: 0.1,
        } as StatePartyOrg,
      ],
      { NY: 20, ME: 5 }
    );
    expect(rolled).toHaveLength(1);
    // Present only in ME (pop 5 out of 25 total) -> diluted 5/25 = 0.2x
    expect(rolled[0].registration).toBe(2);
    expect(rolled[0].registrationShare).toBe(0.02);
  });
});
