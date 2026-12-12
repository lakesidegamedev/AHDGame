import { describe, expect, it } from "vitest";
import { ALL_COUNTRY_IDS, getCountryConfig } from "@/lib/constants/countries";
import { getCycleAnchors } from "@/lib/elections/cycleAnchorContext";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import {
  nationalBudgetDurationYears,
  nationalOmnibusBillSummary,
  nationalOmnibusBillTitle,
  resolveCountryCycleAnchorTurn,
  resolveNationalBudgetProfile,
  usesNationalOmnibus,
} from "./countryBudgetProfile";
import { resolveOmnibusChamberPass } from "./amendments";
import { postElectionTransitionThrough } from "./omnibus";

describe("universal country budget profile", () => {
  it("resolves a valid national budget profile and cosmetic skin for every configured nation", () => {
    const anchors2027 = getCycleAnchors({ startingYear: 2027, preset: "2027-default" });
    for (const countryId of ALL_COUNTRY_IDS) {
      expect(usesNationalOmnibus({ countryId })).toBe(true);
      expect(usesNationalOmnibus({ countryId, stateId: "CA" })).toBe(false);

      const profile = resolveNationalBudgetProfile(countryId);
      expect(profile.durationYears).toBeGreaterThanOrEqual(2);
      expect(profile.durationYears).toBeLessThanOrEqual(7);
      expect(profile.electionCycleTurns).toBe(profile.durationYears * TURNS_PER_YEAR);
      expect(profile.originChamberKey.length).toBeGreaterThan(0);
      expect(profile.executiveTitle.length).toBeGreaterThan(0);
      expect(profile.executiveOfficeKey.length).toBeGreaterThan(0);
      expect(profile.cosmetic.workbenchTitle.length).toBeGreaterThan(0);
      expect(profile.cosmetic.ministryLabel.length).toBeGreaterThan(0);
      expect(profile.cosmetic.palette).toHaveLength(3);

      const title = nationalOmnibusBillTitle(profile, "omnibus", 40, 2028);
      const summary = nationalOmnibusBillSummary(profile, "omnibus", 40);
      expect(title).not.toMatch(/[—–]/);
      expect(summary).not.toMatch(/[—–]/);

      // Anchor lookup never throws for any country in any preset.
      const anchor = resolveCountryCycleAnchorTurn(countryId, anchors2027);
      if (anchor !== undefined) {
        expect(anchor).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("matches each nation's governing election term length and constitutional chambers", () => {
    const us = resolveNationalBudgetProfile("US", getCountryConfig("US", "2027-default"));
    expect(us).toMatchObject({
      durationYears: 4,
      originChamberKey: "house",
      upperChamberKey: "senate",
      bicameralVoting: true,
      amendmentAuthorityMode: "us_floor_leaders",
      filibusterExempt: true,
      executiveTitle: "President",
    });

    const uk = resolveNationalBudgetProfile("UK", getCountryConfig("UK", "2027-default"));
    expect(uk).toMatchObject({
      durationYears: 5,
      originChamberKey: "commons",
      upperChamberKey: null,
      bicameralVoting: false,
      amendmentAuthorityMode: "largest_party_chair",
      filibusterExempt: false,
      executiveTitle: "Prime Minister",
    });
    expect(uk.cosmetic.workbenchTitle).toBe("HM Treasury Finance Bill");
    expect(nationalOmnibusBillTitle(uk, "omnibus", 40, 2028)).toContain("FY 2028-2032");

    const de = resolveNationalBudgetProfile("DE", getCountryConfig("DE", "2027-default"));
    expect(de).toMatchObject({
      durationYears: 4,
      originChamberKey: "bundestag",
      upperChamberKey: null,
      bicameralVoting: false,
      executiveTitle: "Chancellor",
    });
    expect(de.cosmetic.workbenchTitle).toBe("Bundeshaushaltsgesetz");

    const jp = resolveNationalBudgetProfile("JP", getCountryConfig("JP", "2027-default"));
    expect(jp).toMatchObject({
      durationYears: 4,
      originChamberKey: "shugiin",
      upperChamberKey: "sangiin",
      bicameralVoting: true,
      executiveTitle: "Prime Minister",
    });

    const cn = resolveNationalBudgetProfile("CN", getCountryConfig("CN", "2027-default"));
    expect(cn).toMatchObject({
      durationYears: 5,
      originChamberKey: "npc",
      upperChamberKey: null,
      bicameralVoting: false,
    });

    const br = resolveNationalBudgetProfile("BR", getCountryConfig("BR", "2027-default"));
    expect(br).toMatchObject({
      durationYears: 4,
      originChamberKey: "chamber",
      upperChamberKey: "senate",
      bicameralVoting: true,
    });

    const se1979 = resolveNationalBudgetProfile("SE", getCountryConfig("SE", "1979-default"));
    expect(nationalBudgetDurationYears(getCountryConfig("SE", "1979-default"))).toBe(3);
    expect(se1979.durationYears).toBe(3);
  });

  it("supports unicameral passage (UK/DE) and bicameral ping-pong (JP/BR/US)", () => {
    const ukPass = resolveOmnibusChamberPass({
      chamber: "commons",
      lowerChamberKey: "commons",
      upperChamberKey: null,
      amendmentRevision: 1,
    });
    expect(ukPass.outcome).toBe("enrolled");

    const jpFirst = resolveOmnibusChamberPass({
      chamber: "shugiin",
      lowerChamberKey: "shugiin",
      upperChamberKey: "sangiin",
      amendmentRevision: 0,
    });
    expect(jpFirst).toMatchObject({
      outcome: "send_to_chamber",
      targetChamber: "sangiin",
      targetStatus: "active_other",
      isBounceBack: false,
    });

    const jpBounce = resolveOmnibusChamberPass({
      chamber: "sangiin",
      lowerChamberKey: "shugiin",
      upperChamberKey: "sangiin",
      amendmentRevision: 1,
      chamberApprovedRevision: { shugiin: 0 },
    });
    expect(jpBounce).toMatchObject({
      outcome: "send_to_chamber",
      targetChamber: "shugiin",
      targetStatus: "active",
      isBounceBack: true,
    });

    const jpConcur = resolveOmnibusChamberPass({
      chamber: "shugiin",
      lowerChamberKey: "shugiin",
      upperChamberKey: "sangiin",
      amendmentRevision: 1,
      chamberApprovedRevision: { shugiin: 0, sangiin: 1 },
    });
    expect(jpConcur.outcome).toBe("enrolled");
  });

  it("uses each country's own election cycle length for post-election transition bridges", () => {
    // UK 5-year cycle (240 turns): anchor turn 123 -> next election turn 363.
    const cycleTurns = 5 * TURNS_PER_YEAR;
    const bridgeAt370 = postElectionTransitionThrough(370, 40, 123, cycleTurns);
    expect(bridgeAt370).not.toBeNull();
    expect(bridgeAt370!).toBeGreaterThanOrEqual(363 + 63);
  });
});
