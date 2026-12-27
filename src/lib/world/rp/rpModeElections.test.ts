import { describe, expect, it } from "vitest";
import { buildUsRpApportionment, isUsRpMacroRegionIds } from "@/lib/elections/apportionment";
import { resolveNigeriaPresidentialResult } from "@/lib/elections/presidential/nigeriaPresidentialElectionEngine";
import { decideNGPresidentOutcome } from "@/lib/elections/resolution/ngPresidentResolution";
import { seatsForRegion } from "@/lib/elections/scheduling/chamberSpec";
import { DE_BUNDESTAG_SPEC, DE_LANDTAG_SPEC } from "@/lib/countries/de/elections/chamberSpecs";
import { NG_REGIONAL_COUNCIL_SPEC } from "@/lib/countries/ng/elections/chamberSpecs";
import { JP_SANGIIN_SPEC, JP_SHUGIIN_SPEC } from "@/lib/countries/jp/elections/chamberSpecs";
import { allocateSeats } from "@/lib/elections/resolution/seatAllocation";
import { shouldRouteUsHouseBillDirectlyToExecutive } from "@/lib/billLifecycle";
import { allocateListSeatsPerLand } from "@/lib/countries/de/elections/germanyAMS";
import { getJpSangiinClassSeats } from "@/lib/countries/jp/data/jpSeats";
import {
  COUNTRIES_WITH_PRESIDENTIAL_ELECTION_CYCLES,
  getCountryConfig,
} from "@/lib/constants/countries";
import { usesLegacyPresidentialCampaign } from "@/lib/countries/ru/rules/presidentialCampaign";
import { pickNextCanonicalCycle, canonicalTurnsForCycle } from "@/lib/elections/canonicalCycle";
import { cycleAnchorContextFromGameState } from "@/lib/elections/cycleAnchorContext";
import { evaluateEntryChecks, closedFilingLine } from "@/lib/elections/entryPreview";

describe("US 1A RP apportionment", () => {
  const usMacroRegions = [
    { _id: "US_NE", houseDistricts: 74 },
    { _id: "US_MW", houseDistricts: 92 },
    { _id: "US_S", houseDistricts: 165 },
    { _id: "US_W", houseDistricts: 104 },
  ];

  it("detects US RP macro-region ID sets", () => {
    expect(isUsRpMacroRegionIds(usMacroRegions.map((r) => r._id))).toBe(true);
    expect(isUsRpMacroRegionIds(["CA", "TX", "NY"])).toBe(false);
    expect(isUsRpMacroRegionIds([])).toBe(false);
  });

  it("builds 4-region apportionment summing to 435 with no DC or ME/NE splits", () => {
    const app = buildUsRpApportionment(usMacroRegions);
    expect(Object.keys(app.houseSeats).sort()).toEqual(["US_MW", "US_NE", "US_S", "US_W"]);
    expect(Object.values(app.houseSeats).reduce((a, b) => a + b, 0)).toBe(435);
    expect(app.electoralVotes["DC"]).toBeUndefined();
    expect(app.electoralVoteUnits).toHaveLength(4);
    expect(app.electoralVoteUnits.some((u) => u.unitId.includes("_CD"))).toBe(false);
    expect(app.electoralVoteUnits.every((u) => u.electorateShare === 1)).toBe(true);
    expect(Object.values(app.electoralVotes).reduce((a, b) => a + b, 0)).toBe(435);
  });
});

describe("NG single-region presidential spread bypass", () => {
  it("decides 1-region NG_ALL outright by national plurality", () => {
    const result = resolveNigeriaPresidentialResult({
      NG_ALL: { APC: 520, PDP: 480 },
    });
    expect(result.outcome).toBe("won");
    expect(result.winnerPartyId).toBe("APC");
    expect(result.national).toEqual({ APC: 520, PDP: 480 });
  });

  it("sends a tied 1-region NG_ALL race to a runoff", () => {
    const result = resolveNigeriaPresidentialResult({ NG_ALL: { APC: 500, PDP: 500 } }, ["NG_ALL"]);
    expect(result.outcome).toBe("runoff");
    expect(result.runoffPartyIds).toEqual(["APC", "PDP"]);
  });

  it("decideNGPresidentOutcome handles NG_ALL candidate tallies cleanly", () => {
    const decision = decideNGPresidentOutcome(
      [
        { id: "c1", party: "APC" },
        { id: "c2", party: "PDP" },
      ],
      { NG_ALL: { c1: 610, c2: 390 } },
      ["NG_ALL"]
    );
    expect(decision).toEqual({
      outcome: "won",
      winnerCandidateId: "c1",
      winnerPartyId: "APC",
    });
  });
});

describe("RP *_ALL and macro-region seat table fallbacks", () => {
  it("falls back to live state houseDistricts/stateSenateSeats instead of throwing", () => {
    expect(
      seatsForRegion(DE_BUNDESTAG_SPEC, "DE_ALL", { houseDistricts: 299, stateSenateSeats: 69 })
    ).toBe(299);
    expect(
      seatsForRegion(DE_LANDTAG_SPEC, "DE_ALL", { houseDistricts: 299, stateSenateSeats: 69 })
    ).toBe(69);
    expect(
      seatsForRegion(NG_REGIONAL_COUNCIL_SPEC, "NG_ALL", {
        houseDistricts: 360,
        stateSenateSeats: 109,
      })
    ).toBe(109);
    expect(
      seatsForRegion(JP_SHUGIIN_SPEC, "JP_ALL", { houseDistricts: 465, stateSenateSeats: 248 })
    ).toBe(465);
    expect(
      seatsForRegion(
        JP_SANGIIN_SPEC,
        "JP_ALL",
        { houseDistricts: 465, stateSenateSeats: 248 },
        undefined,
        1
      )
    ).toBe(124);
    expect(getJpSangiinClassSeats("2027-default", "JP_ALL", 1)).toBe(124);
    expect(getJpSangiinClassSeats("2027-default", "JP_ALL", 2)).toBe(124);
  });

  it("uses live totalSeats for RP regions in allocateSeats", () => {
    const res = allocateSeats(
      "house",
      "US_NE",
      74,
      [
        { id: "a", votes: 600, party: "D" },
        { id: "b", votes: 400, party: "R" },
      ],
      1000
    );
    expect(res.authoritativeSeats).toBe(74);
    expect(Object.values(res.seatsEstimate).reduce((sum, n) => sum + n, 0)).toBe(74);
  });
});

describe("DE_ALL single-region AMS seat cap", () => {
  it("caps awarded list seats so direct + list never exceeds Bundestag total", () => {
    const allocations = allocateListSeatsPerLand(
      { partySeats: { A: 50, B: 50 }, totalAllocated: 100 },
      {
        byParty: { A: 60, B: 10 },
        byPartyLand: { A: { DE_ALL: 60 }, B: { DE_ALL: 10 } },
        repByPartyLand: {},
        partyRep: {},
        totalDirect: 70,
      },
      {
        national: { A: 500, B: 500 },
        perLand: { A: { DE_ALL: 500 }, B: { DE_ALL: 500 } },
      },
      100
    );
    const totalList = allocations.reduce((sum, a) => sum + a.listSeatsAwarded, 0);
    expect(70 + totalList).toBeLessThanOrEqual(100);
    expect(totalList).toBe(30);
  });
});

describe("Unicameral US RP bill routing", () => {
  it("routes passed US House bills directly to executive in RP mode or with 0 senate seats", () => {
    expect(
      shouldRouteUsHouseBillDirectlyToExecutive({
        countryId: "US",
        currentChamber: "house",
        voteField: "votes",
        regionMode: "rp",
      })
    ).toBe(true);
    expect(
      shouldRouteUsHouseBillDirectlyToExecutive({
        countryId: "US",
        currentChamber: "house",
        voteField: "votes",
        senateSeatCount: 0,
      })
    ).toBe(true);
    expect(
      shouldRouteUsHouseBillDirectlyToExecutive({
        countryId: "US",
        currentChamber: "house",
        voteField: "votes",
        regionMode: "full",
        senateSeatCount: 100,
      })
    ).toBe(false);
    expect(
      shouldRouteUsHouseBillDirectlyToExecutive({
        countryId: "UK",
        currentChamber: "house",
        voteField: "votes",
        regionMode: "rp",
      })
    ).toBe(false);
  });
});

describe("RP 12-turn general-only scheduling and direct presidential routing", () => {
  it("uses 0-turn primary and 12-turn general in RP founding mode", () => {
    const ctx = cycleAnchorContextFromGameState({
      startingYear: 2027,
      preset: "2027-default",
      regionMode: "rp",
      preIteration: { active: true } as never,
    });
    const picked = pickNextCanonicalCycle({
      electionType: "president",
      countryId: "FR",
      prevCycle: 0,
      currentTurn: 1,
      ctx,
    });
    expect(picked).toEqual({ cycle: 0, startTurn: 1, primaryEndTurn: 1, endTurn: 13 });
  });

  it("uses 12-turn general-only window in RP regular mode", () => {
    const ctx = cycleAnchorContextFromGameState({
      startingYear: 2027,
      preset: "2027-default",
      regionMode: "rp",
    });
    const picked = pickNextCanonicalCycle({
      electionType: "president",
      countryId: "TR",
      prevCycle: 0,
      currentTurn: 1,
      ctx,
    });
    expect(picked).not.toBeNull();
    expect(picked!.primaryEndTurn).toBe(picked!.startTurn);
    expect(picked!.endTurn - picked!.startTurn).toBe(12);
    expect(picked!.endTurn).toBe((2028 - 2027 + 1) * 48);
  });

  it("gates TR president anchor to 2027-default only", () => {
    expect(
      canonicalTurnsForCycle({
        electionType: "president",
        countryId: "TR",
        cycle: 1,
        ctx: { startingYear: 2027, preset: "2027-default" },
      })?.endTurn
    ).toBe(96);
    expect(
      canonicalTurnsForCycle({
        electionType: "president",
        countryId: "TR",
        cycle: 1,
        ctx: { startingYear: 2019, preset: "2019-default" },
      })
    ).toBeNull();
  });

  it("restricts legacy presidential campaign engine to US and bespoke countries (NG)", () => {
    expect(usesLegacyPresidentialCampaign({ electionType: "president", countryId: "US" })).toBe(
      true
    );
    expect(usesLegacyPresidentialCampaign({ electionType: "president", countryId: "NG" })).toBe(
      true
    );
    for (const c of ["IR", "MX", "KR", "TW", "FR", "RU", "UKR", "TR", "BR"]) {
      expect(usesLegacyPresidentialCampaign({ electionType: "president", countryId: c })).toBe(
        false
      );
    }
  });

  it("registers all direct presidential countries in COUNTRIES_WITH_PRESIDENTIAL_ELECTION_CYCLES", () => {
    for (const c of ["US", "BR", "MX", "NG", "IR", "KR", "TW", "FR", "RU", "UKR", "TR"] as const) {
      expect(COUNTRIES_WITH_PRESIDENTIAL_ELECTION_CYCLES.has(c)).toBe(true);
    }
  });

  it("configures FR 2027, KR, and TW with parliamentary headOfGovernment and TR 2027 as presidential", () => {
    expect(getCountryConfig("FR", "2027-default").electionSystems.headOfGovernment).toBe(
      "parliamentary"
    );
    expect(getCountryConfig("KR", "2027-default").electionSystems.headOfGovernment).toBe(
      "parliamentary"
    );
    expect(getCountryConfig("TW", "2027-default").electionSystems.headOfGovernment).toBe(
      "parliamentary"
    );
    const tr2027 = getCountryConfig("TR", "2027-default");
    expect(tr2027.governmentType).toBe("presidential");
    expect(tr2027.executiveTitle).toBe("President");
    expect(tr2027.electionSystems.lowerChamber).toBe("pr_dhondt");
    expect(tr2027.electionSystems.headOfGovernment).toBe("fptp");
    expect(tr2027.electionSystems.headOfState).toBe("fptp");
  });

  it("allows filing during general-only races in entryPreview", () => {
    const checks = evaluateEntryChecks({
      open: true,
      primaryEnded: true,
      generalOnly: true,
      raceCountry: "FR",
      characterCountry: "FR",
      homeStateBlocked: false,
      homeState: "FR_ALL",
      raceState: "FR_ALL",
      homeStateDeferred: false,
      termLimitReached: false,
      senateClassHeld: null,
      raceSenateClass: null,
      holdsCommonsSeat: false,
      alreadyEntered: false,
      withdrew: false,
      otherRace: null,
      deferredRules: [],
    });
    expect(checks.find((c) => c.id === "filingOpen")?.status).toBe("pass");
    expect(closedFilingLine(10, { generalOnly: true, endTurn: 22 })).toBe(
      "Filing for this race closed on turn 22."
    );
  });
});
