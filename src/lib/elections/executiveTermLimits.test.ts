import { describe, expect, it } from "vitest";
import type { CareerEvent } from "@/lib/db/types/character";
import {
  getExecutiveTermLimit,
  getExecutiveTermsServed,
  hasReachedExecutiveTermLimit,
  incrementExecutiveTermsServedUpdate,
} from "./executiveTermLimits";

const legacyPresidentHistory: CareerEvent[] = [
  {
    type: "elected",
    office: { type: "president" },
    officeLabel: "President",
    date: new Date(),
  },
  {
    type: "appointed",
    office: { type: "president" },
    officeLabel: "President",
    date: new Date(),
  },
];

describe("executiveTermLimits", () => {
  it("applies the same limit to an NPP's stored terms", () => {
    // The seeded 2027 president: two terms served, no career history.
    expect(hasReachedExecutiveTermLimit({ executiveTermsServed: { US: 2 } }, "US")).toBe(true);
    expect(hasReachedExecutiveTermLimit({ executiveTermsServed: { US: 1 } }, "US")).toBe(false);
    // Terms are per country.
    expect(hasReachedExecutiveTermLimit({ executiveTermsServed: { US: 2 } }, "BR")).toBe(false);
  });

  it("reads the configured US executive term limit", () => {
    expect(getExecutiveTermLimit("US")).toBe(2);
    expect(getExecutiveTermLimit("UK")).toBeNull();
  });

  it("treats missing stored terms as zero", () => {
    expect(getExecutiveTermsServed({}, "US")).toBe(0);
    expect(hasReachedExecutiveTermLimit({}, "US")).toBe(false);
  });

  it("falls back to presidential career history for legacy characters", () => {
    const legacyCharacter = {
      careerHistory: legacyPresidentHistory,
    };
    expect(getExecutiveTermsServed(legacyCharacter, "US")).toBe(2);
    expect(hasReachedExecutiveTermLimit(legacyCharacter, "US")).toBe(true);
  });

  it("excludes a founding elected term from the US limit while retaining total served", () => {
    const character = {
      executiveTermsServed: { US: 2 },
      careerHistory: [
        { ...legacyPresidentHistory[0], foundingTerm: true },
        legacyPresidentHistory[0],
      ],
    };
    expect(getExecutiveTermsServed(character, "US")).toBe(2);
    expect(hasReachedExecutiveTermLimit(character, "US")).toBe(false);
  });

  it("reaches the US limit after two counted terms beyond a founding term", () => {
    const character = {
      executiveTermsServed: { US: 3 },
      careerHistory: [
        { ...legacyPresidentHistory[0], foundingTerm: true },
        legacyPresidentHistory[0],
        legacyPresidentHistory[0],
      ],
    };
    expect(hasReachedExecutiveTermLimit(character, "US")).toBe(true);
  });

  it("excludes a short partial succession term from the US limit while retaining total served", () => {
    const character = {
      executiveTermsServed: { US: 1 },
      careerHistory: [{ ...legacyPresidentHistory[1], shortPartialTerm: true }],
    };
    expect(getExecutiveTermsServed(character, "US")).toBe(1);
    expect(hasReachedExecutiveTermLimit(character, "US")).toBe(false);
  });

  it("lets a US successor who served a short partial term run twice more before the cap", () => {
    const successor = {
      executiveTermsServed: { US: 1 },
      careerHistory: [{ ...legacyPresidentHistory[1], shortPartialTerm: true }],
    };
    const afterOneWin = {
      ...successor,
      executiveTermsServed: { US: 2 },
      careerHistory: [...(successor.careerHistory ?? []), legacyPresidentHistory[0]],
    };
    expect(hasReachedExecutiveTermLimit(successor, "US")).toBe(false);
    expect(hasReachedExecutiveTermLimit(afterOneWin, "US")).toBe(false);
    const afterTwoWins = {
      ...afterOneWin,
      executiveTermsServed: { US: 3 },
      careerHistory: [...(afterOneWin.careerHistory ?? []), legacyPresidentHistory[0]],
    };
    expect(hasReachedExecutiveTermLimit(afterTwoWins, "US")).toBe(true);
  });

  it("still counts a long partial term as a full term", () => {
    const character = {
      executiveTermsServed: { US: 2 },
      careerHistory: [{ ...legacyPresidentHistory[1] }, legacyPresidentHistory[0]],
    };
    expect(hasReachedExecutiveTermLimit(character, "US")).toBe(true);
  });

  it("flags characters who have already reached the configured limit", () => {
    const character = { executiveTermsServed: { US: 2 } };
    expect(hasReachedExecutiveTermLimit(character, "US")).toBe(true);
  });

  it("builds the next-term update payload from the higher of stored or historical terms", () => {
    const character = {
      careerHistory: [legacyPresidentHistory[0]],
    };
    expect(incrementExecutiveTermsServedUpdate(character, "US")).toEqual({
      "executiveTermsServed.US": 2,
    });
  });
});

const legacyUachtaranHistory: CareerEvent[] = [
  {
    type: "elected",
    office: { type: "uachtaran" },
    officeLabel: "Uachtarán na hÉireann",
    date: new Date(),
  },
  {
    type: "elected",
    office: { type: "uachtaran" },
    officeLabel: "Uachtarán na hÉireann",
    date: new Date(),
  },
];

describe("executiveTermLimits — Ireland Uachtarán", () => {
  it("reads Ireland's 2-term Uachtarán limit", () => {
    expect(getExecutiveTermLimit("IE")).toBe(2);
  });

  it("counts uachtaran career events toward the IE limit", () => {
    const character = { careerHistory: legacyUachtaranHistory };
    expect(getExecutiveTermsServed(character, "IE")).toBe(2);
    expect(hasReachedExecutiveTermLimit(character, "IE")).toBe(true);
  });

  it("does NOT count president career events toward the IE limit", () => {
    // A character who served two US presidential terms cannot have those terms
    // double-counted against an Irish Uachtarán run.
    const character = { careerHistory: legacyPresidentHistory };
    expect(getExecutiveTermsServed(character, "IE")).toBe(0);
    expect(hasReachedExecutiveTermLimit(character, "IE")).toBe(false);
  });

  it("US regression: presidential terms still counted for US (no drift)", () => {
    const character = { careerHistory: legacyPresidentHistory };
    expect(getExecutiveTermsServed(character, "US")).toBe(2);
    expect(hasReachedExecutiveTermLimit(character, "US")).toBe(true);
  });
});
