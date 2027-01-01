import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import type {
  Bill,
  BillWhip,
  LegislationType,
  NPP,
  CensusGroupView,
  StateDemographics,
} from "@/lib/db/types";
import {
  computeCrossPressureForces,
  computeDistrictForce,
  DISTRICT_DERIVED_MAX,
  resolveDistrictPressureDomain,
  computeDonorsForce,
  computeIdeologyForce,
  computePartyLineForce,
  computeWhipForce,
  verdictFromForces,
} from "./crossPressure";
import { getRegionCensusData } from "@/lib/seeds/regionCensusData";
import type { Layer1Config } from "@/lib/seeds/stateDemographicsPure";

function makeNPP(overrides: Partial<NPP> = {}): NPP {
  return {
    _id: new ObjectId(),
    name: "Test NPP",
    homeState: "OH",
    party: "1",
    politicalInfluence: 50,
    favorability: 50,
    policies: { economic: 0, social: 0, domainPositions: {} },
    currentOffice: null,
    personality: { loyalty: 50, ambition: 50, stubbornness: 50 },
    generatedAt: new Date(),
    retiredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    donorBaseLevel: 0,
    ...overrides,
  };
}

function makeBill(overrides: Partial<Bill> = {}): Bill {
  return {
    _id: new ObjectId(),
    title: "Test Bill",
    summary: "",
    status: "active",
    originChamber: "house",
    currentChamber: "house",
    sponsorId: null,
    sponsorName: "Sponsor",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    proposedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Bill;
}

function makeWhip(direction: "for" | "against", mode?: "soft" | "hard"): BillWhip {
  return {
    _id: new ObjectId(),
    targetType: "bill",
    targetId: new ObjectId(),
    chamber: "house",
    direction,
    mode,
    issuedBy: "nationalParty",
    countryId: "US",
    partyId: "1",
    audience: "npp",
    attemptNumber: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeTaxType(): LegislationType {
  return {
    _id: "tax-policy",
    name: "Tax Policy",
    description: "",
    policyDomain: "economic",
    subCategory: "tax",
    positions: [],
    policyOptions: [
      {
        id: "raise-taxes",
        name: "Raise taxes",
        stance: "left",
        effectDirection: 1,
        economic: -3,
        social: 0,
        bucketApprovals: {
          "age:young": -40,
          "wealth:low": 30,
        },
      },
    ],
  };
}

describe("computeIdeologyForce", () => {
  it("returns 0 when bill has no policy provision and no top-level legislation type", () => {
    const npp = makeNPP();
    const bill = makeBill();
    expect(computeIdeologyForce(npp, bill)).toBe(0);
  });

  it("supports a left-coded option even when effectDirection is positive", () => {
    const npp = makeNPP({
      policies: { economic: -2, social: -2, domainPositions: {} },
    });
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "clean-energy",
          policyOptionId: "green-new-deal",
          effectDirection: 1,
          economic: -3,
          social: -3,
        },
      ],
    });

    expect(computeIdeologyForce(npp, bill)).toBeGreaterThan(50);
  });

  it("opposes a left-coded option for a right-leaning NPP", () => {
    const npp = makeNPP({
      policies: { economic: 2, social: 2, domainPositions: {} },
    });
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "clean-energy",
          policyOptionId: "green-new-deal",
          effectDirection: 1,
          economic: -3,
          social: -3,
        },
      ],
    });

    expect(computeIdeologyForce(npp, bill)).toBeLessThan(-50);
  });

  it("supports a right-coded option even when effectDirection is negative", () => {
    const npp = makeNPP({
      policies: { economic: 2, social: 2, domainPositions: {} },
    });
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "justice",
          policyOptionId: "punitive",
          effectDirection: -1,
          economic: 3,
          social: 3,
        },
      ],
    });

    expect(computeIdeologyForce(npp, bill)).toBeGreaterThan(50);
  });

  it("uses the selected policy option vector when a provision has no frozen vector", () => {
    const npp = makeNPP({
      policies: { economic: -2, social: 0, domainPositions: {} },
    });
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "tax-policy",
          policyOptionId: "raise-taxes",
          effectDirection: 1,
        },
      ],
    });

    expect(computeIdeologyForce(npp, bill, makeTaxType())).toBe(40);
  });

  it("keeps legacy domain stance fallback for top-level bills", () => {
    const npp = makeNPP({
      policies: { economic: 0, social: 0, domainPositions: { "tax-policy": 5 } },
    });
    const bill = makeBill({ legislationTypeId: "tax-policy", effectDirection: 1 });

    expect(computeIdeologyForce(npp, bill)).toBe(100);
  });

  it("uses a left-friendly legacy economic fallback when no domain stance exists", () => {
    const npp = makeNPP({
      policies: { economic: -4, social: 0, domainPositions: {} },
    });
    const bill = makeBill({ legislationTypeId: "tax-policy", effectDirection: 1 });

    expect(computeIdeologyForce(npp, bill)).toBe(80);
  });
});

describe("computeWhipForce", () => {
  it("returns 0 when no whips are present", () => {
    const npp = makeNPP();
    expect(computeWhipForce(npp, { partyWhip: null, caucusWhip: null })).toBe(0);
  });

  it("returns base party-whip pull gated by full compliance for a fully loyal NPP", () => {
    const npp = makeNPP({ personality: { loyalty: 100, ambition: 50, stubbornness: 0 } });
    const result = computeWhipForce(npp, { partyWhip: makeWhip("for"), caucusWhip: null });
    expect(result).toBe(60);
  });

  it("cuts soft party-whip pull in half", () => {
    const npp = makeNPP({ personality: { loyalty: 100, ambition: 50, stubbornness: 0 } });
    const result = computeWhipForce(npp, {
      partyWhip: makeWhip("for", "soft"),
      caucusWhip: null,
    });
    expect(result).toBe(30);
  });

  it("damps whip pull for stubborn, disloyal NPPs", () => {
    const npp = makeNPP({ personality: { loyalty: 0, ambition: 50, stubbornness: 100 } });
    const result = computeWhipForce(npp, { partyWhip: makeWhip("for"), caucusWhip: null });
    expect(result).toBe(0);
  });

  it("flips sign when whip is AGAINST", () => {
    const npp = makeNPP({ personality: { loyalty: 100, ambition: 50, stubbornness: 0 } });
    const result = computeWhipForce(npp, { partyWhip: makeWhip("against"), caucusWhip: null });
    expect(result).toBe(-60);
  });
});

describe("computeDistrictForce", () => {
  function makeStateDemographics(stateId = "OH", countryId: "US" | "UK" = "US"): CensusGroupView {
    return {
      _id: stateId,
      countryId,
      categoryWeights: {},
      groups: {},
      lastUpdated: new Date(),
    };
  }

  it("returns 0 when bill has no policy option", () => {
    const bill = makeBill({
      provisions: [{ type: "policy", legislationTypeId: "tax-policy", effectDirection: 1 }],
    });
    expect(computeDistrictForce(bill, makeTaxType(), makeStateDemographics())).toBe(0);
  });

  it("weights bucket approvals by the state's census share", () => {
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "tax-policy",
          policyOptionId: "raise-taxes",
          effectDirection: 1,
        },
      ],
    });
    const census = getRegionCensusData("US", "OH", undefined) as Layer1Config;
    const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
    const young = census.age.young / sum(census.age);
    const low = census.wealth.low / sum(census.wealth);
    const expected = ((-40 * young + 30 * low) / 4) * 1;
    const result = computeDistrictForce(bill, makeTaxType(), makeStateDemographics());
    expect(result).toBeCloseTo(expected, 5);
    expect(result).not.toBe(0);
  });

  it("returns 0 when the state has no census", () => {
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "tax-policy",
          policyOptionId: "raise-taxes",
          effectDirection: 1,
        },
      ],
    });
    expect(computeDistrictForce(bill, makeTaxType(), makeStateDemographics("ZZ"))).toBe(0);
  });

  it("returns 0 when state has no demographic data", () => {
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "tax-policy",
          policyOptionId: "raise-taxes",
          effectDirection: 1,
        },
      ],
    });
    expect(computeDistrictForce(bill, makeTaxType(), null)).toBe(0);
  });

  it("returns 0 when legislation type is missing", () => {
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "tax-policy",
          policyOptionId: "raise-taxes",
          effectDirection: 1,
        },
      ],
    });
    expect(computeDistrictForce(bill, null, makeStateDemographics())).toBe(0);
  });
});

describe("computeDonorsForce", () => {
  it("returns 0 with a silent label when donor base is 0", () => {
    const npp = makeNPP({ donorBaseLevel: 0 });
    const bill = makeBill({ legislationTypeId: "tax-policy", effectDirection: 1 });
    const result = computeDonorsForce(npp, bill);
    expect(result.force).toBe(0);
    expect(result.label).toMatch(/silent/i);
  });

  it("scales by donor base and policy-vector alignment", () => {
    const npp = makeNPP({
      donorBaseLevel: 4,
      policies: { economic: -2, social: -2, domainPositions: {} },
    });
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "clean-energy",
          policyOptionId: "green-new-deal",
          effectDirection: 1,
          economic: -3,
          social: -3,
        },
      ],
    });
    const result = computeDonorsForce(npp, bill);
    expect(result.force).toBeGreaterThan(40);
    expect(result.label).toMatch(/aligns/i);
  });

  it("opposes when the NPP is misaligned with the policy vector", () => {
    const npp = makeNPP({
      donorBaseLevel: 4,
      policies: { economic: 2, social: 2, domainPositions: {} },
    });
    const bill = makeBill({
      provisions: [
        {
          type: "policy",
          legislationTypeId: "clean-energy",
          policyOptionId: "green-new-deal",
          effectDirection: 1,
          economic: -3,
          social: -3,
        },
      ],
    });
    const result = computeDonorsForce(npp, bill);
    expect(result.force).toBeLessThan(-40);
    expect(result.label).toMatch(/opposes/i);
  });
});

describe("verdictFromForces", () => {
  it("produces FOR when sum > 5", () => {
    expect(verdictFromForces({ ideology: 6, whip: 0, district: 0, donors: 0 })).toBe("for");
  });

  it("produces AGAINST when sum < -5", () => {
    expect(verdictFromForces({ ideology: -6, whip: 0, district: 0, donors: 0 })).toBe("against");
  });

  it("produces ABSTAIN inside the dead zone", () => {
    expect(verdictFromForces({ ideology: 4, whip: -3, district: 4, donors: 0 })).toBe("abstain");
  });

  it("treats exact boundary as abstain", () => {
    expect(verdictFromForces({ ideology: 5, whip: 0, district: 0, donors: 0 })).toBe("abstain");
    expect(verdictFromForces({ ideology: -5, whip: 0, district: 0, donors: 0 })).toBe("abstain");
  });
});

describe("computePartyLineForce", () => {
  it("returns positive force when NPP is in sponsor party", () => {
    const npp = makeNPP({
      party: "dem",
      personality: { loyalty: 50, ambition: 50, stubbornness: 50 },
    });
    const force = computePartyLineForce(npp, "dem");
    expect(force).toBeGreaterThan(5); // must exceed VERDICT_THRESHOLD to break ties
  });

  it("returns 0 when NPP is not in sponsor party", () => {
    const npp = makeNPP({ party: "dem" });
    expect(computePartyLineForce(npp, "rep")).toBe(0);
  });

  it("returns 0 when sponsorParty is undefined", () => {
    const npp = makeNPP({ party: "dem" });
    expect(computePartyLineForce(npp, undefined)).toBe(0);
  });

  it("scales with compliance — loyal NPP gets stronger party bias than stubborn one", () => {
    const loyal = makeNPP({
      party: "dem",
      personality: { loyalty: 100, ambition: 50, stubbornness: 0 },
    });
    const stubborn = makeNPP({
      party: "dem",
      personality: { loyalty: 0, ambition: 50, stubbornness: 100 },
    });
    expect(computePartyLineForce(loyal, "dem")).toBeGreaterThan(
      computePartyLineForce(stubborn, "dem")
    );
  });
});

describe("computeCrossPressureForces (integration)", () => {
  it("composes all four forces deterministically", () => {
    const npp = makeNPP({
      donorBaseLevel: 3,
      personality: { loyalty: 100, ambition: 50, stubbornness: 0 },
      policies: { economic: -2, social: 0, domainPositions: {} },
    });
    const bill = makeBill({
      legislationTypeId: "tax-policy",
      effectDirection: 1,
      provisions: [
        {
          type: "policy",
          legislationTypeId: "tax-policy",
          policyOptionId: "raise-taxes",
          effectDirection: 1,
        },
      ],
    });
    const legType = makeTaxType();
    legType.policyOptions![0].bucketApprovals = { "age:young": 100 };
    const demographics: CensusGroupView = {
      _id: "OH",
      countryId: "US",
      categoryWeights: {},
      groups: {},
      lastUpdated: new Date(),
    };
    const census = getRegionCensusData("US", "OH", undefined) as Layer1Config;
    const ageTotal = Object.values(census.age).reduce((a, b) => a + b, 0);
    const expectedDistrict = (100 * (census.age.young / ageTotal)) / 4;

    const { forces, donorsLabel } = computeCrossPressureForces(npp, bill, {
      legislationType: legType,
      homeStateDemographics: demographics,
      whips: { partyWhip: makeWhip("for"), caucusWhip: null },
    });

    expect(forces.ideology).toBeCloseTo(40, 5);
    expect(forces.whip).toBe(60);
    expect(forces.district).toBeCloseTo(expectedDistrict, 5);
    expect(forces.donors).toBeCloseTo(24, 5);
    expect(donorsLabel).toMatch(/aligns/i);
    expect(verdictFromForces(forces)).toBe("for");
  });
});

describe("European integration votes", () => {
  it("lets opposing policy positions support or oppose the same treaty", () => {
    const bill = makeBill({
      provisions: [{ type: "european_treaty", treaty: "maastricht", action: "ratify" }],
    });
    const integration = makeNPP({ policies: { economic: 2, social: -3 } });
    const sovereignty = makeNPP({ policies: { economic: -3, social: 5 } });
    expect(computeIdeologyForce(integration, bill)).toBeGreaterThan(0);
    expect(computeIdeologyForce(sovereignty, bill)).toBeLessThan(0);
    const rejection = makeBill({
      provisions: [{ type: "european_treaty", treaty: "maastricht", action: "reject" }],
    });
    expect(computeIdeologyForce(integration, rejection)).toBeLessThan(0);
    expect(computeIdeologyForce(sovereignty, rejection)).toBeGreaterThan(0);
  });
  it("keeps euro policy preference subject to ordinary party whips", () => {
    const bill = makeBill({ provisions: [{ type: "euro_adoption" }] });
    const npp = makeNPP({
      policies: { economic: 5, social: -5 },
      personality: { loyalty: 100, ambition: 50, stubbornness: 0 },
    });
    const ideology = computeIdeologyForce(npp, bill);
    expect(ideology).toBeGreaterThan(0);
    expect(
      ideology + computeWhipForce(npp, { partyWhip: makeWhip("against", "hard"), caucusWhip: null })
    ).toBeLessThan(0);
  });
});

describe("computeIdeologyForce: economic system reform", () => {
  const reform = (target: "market" | "dual_track" | "command") =>
    makeBill({ provisions: [{ type: "economic_system_reform", target }] });

  it("a command-left legislator opposes liberalization and backs the plan", () => {
    const npp = makeNPP({ policies: { economic: -3, social: 0, domainPositions: {} } });
    expect(computeIdeologyForce(npp, reform("market"))).toBeCloseTo(-60, 5);
    expect(computeIdeologyForce(npp, reform("command"))).toBeCloseTo(60, 5);
  });

  it("a market-right legislator backs liberalization, more for the full market", () => {
    const npp = makeNPP({ policies: { economic: 4, social: 0, domainPositions: {} } });
    expect(computeIdeologyForce(npp, reform("market"))).toBeGreaterThan(
      computeIdeologyForce(npp, reform("dual_track"))
    );
    expect(computeIdeologyForce(npp, reform("dual_track"))).toBeGreaterThan(0);
  });
});

describe("computeDistrictForce: affinity-derived Wave 1 pressure", () => {
  const makeWave1Type = (
    policyDomain: string,
    economic: number,
    social = 0,
    bucketApprovals?: Record<string, number>
  ): LegislationType =>
    ({
      _id: `test_${policyDomain}`,
      policyDomain,
      policyOptions: [
        {
          id: "opt_a",
          economic,
          social,
          ...(bucketApprovals !== undefined ? { bucketApprovals } : {}),
        },
      ],
    }) as unknown as LegislationType;

  const bill = makeBill({
    provisions: [
      {
        type: "policy",
        legislationTypeId: "test_tax",
        policyOptionId: "opt_a",
        effectDirection: 1,
      },
    ],
  });

  it("maps Wave 1 domains and rejects empty-table and Wave 2 domains", () => {
    expect(resolveDistrictPressureDomain("education")).toBe("education");
    expect(resolveDistrictPressureDomain("economy")).toBe("economic");
    expect(resolveDistrictPressureDomain("economic")).toBe("economic");
    expect(resolveDistrictPressureDomain("defense")).toBe("defense");
    expect(resolveDistrictPressureDomain("environment")).toBe("environment");
    expect(resolveDistrictPressureDomain("healthcare")).toBe("healthcare");
    expect(resolveDistrictPressureDomain("tax")).toBe("tax");
    expect(resolveDistrictPressureDomain("infrastructure")).toBe("infrastructure");
    expect(resolveDistrictPressureDomain("agriculture")).toBeNull();
    expect(resolveDistrictPressureDomain("technology")).toBeNull();
    expect(resolveDistrictPressureDomain("governance")).toBeNull();
    expect(resolveDistrictPressureDomain("custom")).toBeNull();
    expect(resolveDistrictPressureDomain(undefined)).toBeNull();
  });

  it("derives non-zero state-differentiated pull for Wave 1 US bills and flips with option sign", () => {
    const legRight = makeWave1Type("tax", 3, 0);
    const legLeft = makeWave1Type("tax", -3, 0);
    const ny = { _id: "NY", countryId: "US" } as StateDemographics;
    const wy = { _id: "WY", countryId: "US" } as StateDemographics;

    const nyRight = computeDistrictForce(bill, legRight, ny, { preset: "2027-default" });
    const wyRight = computeDistrictForce(bill, legRight, wy, { preset: "2027-default" });
    const wyLeft = computeDistrictForce(bill, legLeft, wy, { preset: "2027-default" });

    expect(nyRight).not.toBe(0);
    expect(wyRight).not.toBe(0);
    expect(nyRight).not.toBeCloseTo(wyRight, 3);
    expect(wyLeft).toBeCloseTo(-wyRight, 5);
    expect(Math.abs(wyRight)).toBeLessThanOrEqual(DISTRICT_DERIVED_MAX);
  });

  it("reflects strong UK healthcare consensus (left favored, right opposed)", () => {
    const uk = { _id: "LON", countryId: "UK" } as StateDemographics;
    const expand = makeWave1Type("healthcare", -3, 0);
    const privatize = makeWave1Type("healthcare", 3, 0);

    const expandForce = computeDistrictForce(bill, expand, uk, { preset: "2027-default" });
    const privatizeForce = computeDistrictForce(bill, privatize, uk, { preset: "2027-default" });

    expect(expandForce).toBeGreaterThan(0);
    expect(privatizeForce).toBeLessThan(0);
    expect(expandForce).toBeCloseTo(-privatizeForce, 5);
  });

  it("forwards preset so Canada uses the 2027-default census bundle", () => {
    const ca = { _id: "CA_ON", countryId: "CA" } as StateDemographics;
    const leg = makeWave1Type("tax", 3, 0);

    expect(computeDistrictForce(bill, leg, ca, { preset: undefined })).toBe(0);
    expect(computeDistrictForce(bill, leg, ca, { preset: "2027-default" })).not.toBe(0);
  });

  it("returns 0 for centrist options, excluded domains, and countries without own affinity tables", () => {
    const ny = { _id: "NY", countryId: "US" } as StateDemographics;
    const fr = { _id: "IDF", countryId: "FR" } as StateDemographics;

    expect(computeDistrictForce(bill, makeWave1Type("tax", 0, 0), ny)).toBe(0);
    expect(computeDistrictForce(bill, makeWave1Type("tax", 2, -2), ny)).toBe(0);
    expect(computeDistrictForce(bill, makeWave1Type("agriculture", 4, 0), ny)).toBe(0);
    expect(computeDistrictForce(bill, makeWave1Type("technology", 4, 0), ny)).toBe(0);
    expect(computeDistrictForce(bill, makeWave1Type("governance", 4, 0), ny)).toBe(0);
    expect(computeDistrictForce(bill, makeWave1Type("tax", 4, 0), fr)).toBe(0);
  });

  it("clamps extreme derived pressure within DISTRICT_DERIVED_MAX", () => {
    const uk = { _id: "LON", countryId: "UK" } as StateDemographics;
    const extreme = makeWave1Type("healthcare", -10, -10);
    const force = computeDistrictForce(bill, extreme, uk, { preset: "2027-default" });
    expect(Math.abs(force)).toBeLessThanOrEqual(DISTRICT_DERIVED_MAX);
  });

  it("keeps explicit bucketApprovals authoritative and falls through on empty objects", () => {
    const ny = { _id: "NY", countryId: "US" } as StateDemographics;
    const explicit = makeWave1Type("tax", 3, 0, { "age:young": -40, "wealth:low": 30 });
    const emptyExplicit = makeWave1Type("tax", 3, 0, {});

    const derived = computeDistrictForce(bill, makeWave1Type("tax", 3, 0), ny, {
      preset: "2027-default",
    });
    expect(computeDistrictForce(bill, emptyExplicit, ny, { preset: "2027-default" })).toBeCloseTo(
      derived,
      5
    );
    expect(computeDistrictForce(bill, explicit, ny, { preset: "2027-default" })).not.toBeCloseTo(
      derived,
      3
    );
  });

  it("honors derivedEnabled: false kill switch without silencing explicit bucketApprovals", () => {
    const ny = { _id: "NY", countryId: "US" } as StateDemographics;
    const derivedOnly = makeWave1Type("tax", 3, 0);
    const explicit = makeWave1Type("tax", 3, 0, { "age:young": -40, "wealth:low": 30 });

    expect(
      computeDistrictForce(bill, derivedOnly, ny, {
        preset: "2027-default",
        derivedEnabled: false,
      })
    ).toBe(0);
    expect(
      computeDistrictForce(bill, explicit, ny, {
        preset: "2027-default",
        derivedEnabled: false,
      })
    ).not.toBe(0);
  });

  it("threads preset and districtPressureEnabled through computeCrossPressureForces", () => {
    const npp = makeNPP({
      homeState: "CA_ON",
      countryId: "CA",
      policies: { economic: 0, social: 0, domainPositions: {} },
    });
    const ca = { _id: "CA_ON", countryId: "CA" } as StateDemographics;
    const leg = makeWave1Type("tax", 3, 0);

    const enabled = computeCrossPressureForces(npp, bill, {
      legislationType: leg,
      homeStateDemographics: ca,
      preset: "2027-default",
      districtPressureEnabled: true,
      whips: { partyWhip: null, caucusWhip: null },
    });
    const disabled = computeCrossPressureForces(npp, bill, {
      legislationType: leg,
      homeStateDemographics: ca,
      preset: "2027-default",
      districtPressureEnabled: false,
      whips: { partyWhip: null, caucusWhip: null },
    });
    const noPreset = computeCrossPressureForces(npp, bill, {
      legislationType: leg,
      homeStateDemographics: ca,
      whips: { partyWhip: null, caucusWhip: null },
    });

    expect(enabled.forces.district).not.toBe(0);
    expect(disabled.forces.district).toBe(0);
    expect(noPreset.forces.district).toBe(0);
  });
});
