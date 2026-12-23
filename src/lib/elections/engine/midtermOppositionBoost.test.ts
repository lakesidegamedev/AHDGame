import { describe, expect, it } from "vitest";
import type { Election } from "@/lib/db/types/election";
import {
  MIDTERM_OPPOSITION_MULTIPLIER,
  US_MIDTERM_OPPOSITION_MULTIPLIER,
  buildMidtermOppositionModifierByParty,
  isMidtermOppositionBoostEligible,
  midtermMultiplierForElection,
  midtermOppositionModifierToPct,
  resolveEffectiveGoverningPartyIds,
} from "./midtermOppositionBoost";

function election(overrides: Partial<Election>): Election {
  return {
    countryId: "UK",
    electionType: "regionalCouncil",
    state: "SCO",
    cycle: 1,
    status: "active",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Election;
}

describe("midterm opposition boost", () => {
  it("boosts opposition and independents while leaving the governing coalition neutral", () => {
    const modifiers = buildMidtermOppositionModifierByParty(
      new Set(["1", "3"]),
      new Set(["1", "2", "3", "independent"])
    );
    expect(modifiers).toEqual(
      new Map([
        ["2", MIDTERM_OPPOSITION_MULTIPLIER],
        ["independent", MIDTERM_OPPOSITION_MULTIPLIER],
      ])
    );
    const pct = midtermOppositionModifierToPct(modifiers);
    expect(pct["2"]).toBeCloseTo(5);
    expect(pct.independent).toBeCloseTo(5);
  });

  it("no-ops when there is no formed government", () => {
    expect(buildMidtermOppositionModifierByParty(new Set(), new Set(["1", "2"]))).toEqual(
      new Map()
    );
  });

  it("only activates for post-transition off-cycle UK cohorts", () => {
    expect(isMidtermOppositionBoostEligible(election({ state: "SCO", cycle: 1 }))).toBe(true);
    expect(isMidtermOppositionBoostEligible(election({ state: "SCO", cycle: 0 }))).toBe(false);
    expect(isMidtermOppositionBoostEligible(election({ state: "WMI", cycle: 1 }))).toBe(false);
    expect(
      isMidtermOppositionBoostEligible(election({ countryId: "JP", state: "HOK", cycle: 1 }))
    ).toBe(false);
  });

  it("activates for US midterm cycles while staying off in presidential election years", () => {
    const houseMidterm = election({
      countryId: "US",
      electionType: "house",
      state: "PA",
      cycle: 1,
      electionYear: 2042,
    });
    const housePres = election({
      countryId: "US",
      electionType: "house",
      state: "PA",
      cycle: 10,
      electionYear: 2040,
    });
    expect(isMidtermOppositionBoostEligible(houseMidterm)).toBe(true);
    expect(midtermMultiplierForElection(houseMidterm)).toBe(US_MIDTERM_OPPOSITION_MULTIPLIER);
    expect(isMidtermOppositionBoostEligible(housePres)).toBe(false);
  });

  it("handles US special elections without electionYear using turn-derived calendar year", () => {
    const ctx2027 = { preset: "2027-default", startingYear: 2027 };
    // Turn 816..864 in 2027-default (48 turns/year) lands in 2044 at endTurn 864 (presidential)
    // vs endTurn 816 (year 2043, off-year).
    const specialOffYear = election({
      countryId: "US",
      electionType: "special_governor",
      state: "MT",
      cycle: 0,
      startTurn: 780,
      endTurn: 816,
    });
    const specialPresYear = election({
      countryId: "US",
      electionType: "special_governor",
      state: "MT",
      cycle: 0,
      startTurn: 817,
      endTurn: 864,
    });
    expect(isMidtermOppositionBoostEligible(specialOffYear, ctx2027)).toBe(true);
    expect(isMidtermOppositionBoostEligible(specialPresYear, ctx2027)).toBe(false);
  });

  it("prefers the live sitting president party over stale governmentFormations for presidential systems", () => {
    const effective = resolveEffectiveGoverningPartyIds({
      governingPartyIds: new Set(["2"]),
      presidentPartyId: "1",
    });
    expect(effective).toEqual(new Set(["1"]));

    const modifiers = buildMidtermOppositionModifierByParty(
      effective,
      new Set(["1", "2", "3"]),
      US_MIDTERM_OPPOSITION_MULTIPLIER
    );
    expect(modifiers).toEqual(
      new Map([
        ["2", US_MIDTERM_OPPOSITION_MULTIPLIER],
        ["3", US_MIDTERM_OPPOSITION_MULTIPLIER],
      ])
    );

    // Parliamentary countries have no presidentPartyId and keep coalition governing parties.
    expect(
      resolveEffectiveGoverningPartyIds({
        governingPartyIds: new Set(["1", "3"]),
        presidentPartyId: null,
      })
    ).toEqual(new Set(["1", "3"]));
  });
});
