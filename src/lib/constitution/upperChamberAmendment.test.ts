import { describe, expect, it } from "vitest";
import {
  CA_PROVINCE_IDS,
  apportionUpperChamberSeats,
  assessRegionalRatification,
  billHasUpperChamberReform,
  describeUpperChamberReform,
  ratificationModelForCountry,
  upperChamberAmendmentAllowed,
  validateUpperChamberReformConfig,
  type UpperChamberReformConfig,
} from "./upperChamberAmendment";

const BASE: UpperChamberReformConfig = {
  electoralSystem: "fptp",
  seatAllocation: "equal_per_region",
  termYears: 6,
  classCount: 2,
  classGrouping: "by_region",
  classElectionIntervalTurns: 48,
  deadlockMode: "lower_house_override",
  suspensiveVetoTurns: 12,
};

describe("validateUpperChamberReformConfig", () => {
  it("accepts a valid configuration and normalises it", () => {
    const result = validateUpperChamberReformConfig({ ...BASE, extraJunk: true });
    expect(result).toEqual({ ok: true, config: BASE });
  });

  it("rejects out-of-range slider values", () => {
    expect(validateUpperChamberReformConfig({ ...BASE, termYears: 9 }).ok).toBe(false);
    expect(validateUpperChamberReformConfig({ ...BASE, termYears: 1 }).ok).toBe(false);
    expect(validateUpperChamberReformConfig({ ...BASE, classCount: 4 }).ok).toBe(false);
    expect(validateUpperChamberReformConfig({ ...BASE, classElectionIntervalTurns: 4 }).ok).toBe(
      false
    );
    expect(validateUpperChamberReformConfig({ ...BASE, suspensiveVetoTurns: 2 }).ok).toBe(false);
    expect(validateUpperChamberReformConfig({ ...BASE, electoralSystem: "list" }).ok).toBe(false);
    expect(validateUpperChamberReformConfig({ ...BASE, deadlockMode: "veto" }).ok).toBe(false);
  });

  it("rejects non-integer or missing numeric controls", () => {
    expect(validateUpperChamberReformConfig({ ...BASE, termYears: 5.5 }).ok).toBe(false);
    expect(
      validateUpperChamberReformConfig({ ...BASE, classElectionIntervalTurns: undefined }).ok
    ).toBe(false);
  });

  it("accepts class counts 1, 2 and 3", () => {
    for (const classCount of [1, 2, 3] as const) {
      expect(validateUpperChamberReformConfig({ ...BASE, classCount }).ok).toBe(true);
    }
  });
});

describe("describeUpperChamberReform", () => {
  it("mentions the chosen values in plain English", () => {
    const text = describeUpperChamberReform({
      ...BASE,
      electoralSystem: "proportional",
      seatAllocation: "population",
      termYears: 4,
      classCount: 3,
      classGrouping: "by_region_group",
      classElectionIntervalTurns: 24,
      deadlockMode: "suspensive_veto",
      suspensiveVetoTurns: 8,
    });
    expect(text).toContain("proportional representation");
    expect(text).toContain("seats by population");
    expect(text).toContain("4-year terms");
    expect(text).toContain("3 classes");
    expect(text).toContain("class elections every 24 turns");
    expect(text).toContain("8-turn suspensive veto");
  });
});

describe("apportionUpperChamberSeats", () => {
  it("splits seats equally per region and spreads the remainder", () => {
    const regions = [
      { id: "A", population: 100 },
      { id: "B", population: 90 },
      { id: "C", population: 10 },
    ];
    const seats = apportionUpperChamberSeats(regions, 7, "equal_per_region");
    expect(seats).toEqual({ A: 3, B: 2, C: 2 });
    expect(Object.values(seats).reduce((a, b) => a + b, 0)).toBe(7);
  });

  it("apportions by population summing to the total", () => {
    const regions = [
      { id: "A", population: 50 },
      { id: "B", population: 30 },
      { id: "C", population: 20 },
    ];
    const seats = apportionUpperChamberSeats(regions, 10, "population");
    expect(seats).toEqual({ A: 5, B: 3, C: 2 });
  });
});

describe("assessRegionalRatification", () => {
  const regions = [
    { id: "A", population: 100 },
    { id: "B", population: 100 },
    { id: "C", population: 100 },
    { id: "D", population: 100 },
  ];

  it("uses three-quarters for the generic model and the US", () => {
    expect(ratificationModelForCountry("US")).toBe("us_states");
    expect(ratificationModelForCountry("CA")).toBe("ca_provinces");
    expect(ratificationModelForCountry("UK")).toBe("regions_three_quarters");

    expect(assessRegionalRatification("us_states", regions, {}).requiredRegions).toBe(3);
    expect(
      assessRegionalRatification("us_states", regions, { A: "approved", B: "approved" }).status
    ).toBe("pending");
    expect(
      assessRegionalRatification("us_states", regions, {
        A: "approved",
        B: "approved",
        C: "approved",
      }).status
    ).toBe("ratified");
    expect(
      assessRegionalRatification("us_states", regions, {
        A: "approved",
        B: "rejected",
        C: "rejected",
      }).status
    ).toBe("failed");
  });

  it("uses 7 of 10 provinces and 50% of the population for Canada", () => {
    const provinces = CA_PROVINCE_IDS.map((id, index) => ({
      id,
      population: index === 0 ? 60 : 10,
    }));
    const sevenSmall = Object.fromEntries(
      provinces.slice(1, 8).map((p) => [p.id, "approved" as const])
    );
    // 7 provinces approve but they hold 7/140 of the population.
    const withoutPopulation = assessRegionalRatification("ca_provinces", provinces, sevenSmall);
    expect(withoutPopulation.approved).toBe(7);
    expect(withoutPopulation.status).toBe("pending");

    const withOntario = assessRegionalRatification("ca_provinces", provinces, {
      ...sevenSmall,
      CA_ON: "approved",
    });
    expect(withOntario.status).toBe("ratified");
    expect(withOntario.approvedPopulationShare).toBeGreaterThanOrEqual(0.5);

    const cannotReach = assessRegionalRatification("ca_provinces", provinces, {
      CA_ON: "rejected",
      CA_QC: "rejected",
      CA_BC: "rejected",
      CA_AB: "rejected",
    });
    expect(cannotReach.status).toBe("failed");
  });
});

describe("upperChamberAmendmentAllowed", () => {
  it("blocks RP mode only", () => {
    expect(upperChamberAmendmentAllowed("rp")).toBe(false);
    expect(upperChamberAmendmentAllowed("full")).toBe(true);
    expect(upperChamberAmendmentAllowed(undefined)).toBe(true);
  });
});

describe("billHasUpperChamberReform", () => {
  it("detects the provision without matching other reform types", () => {
    expect(billHasUpperChamberReform([{ type: "constitutional_reform" }])).toBe(false);
    expect(billHasUpperChamberReform([{ type: "upper_chamber_reform" }])).toBe(true);
    expect(billHasUpperChamberReform(undefined)).toBe(false);
  });
});
