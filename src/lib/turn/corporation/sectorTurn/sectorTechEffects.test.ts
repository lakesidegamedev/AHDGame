import { describe, expect, it } from "vitest";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import { NEUTRAL_TECH_EFFECTS } from "@/lib/constants/techTree";
import { withEnergyTransition } from "@/lib/energyTransition/policies";
import { NO_TRANSITION_POLICY } from "@/lib/energyTransition/rules";
import { createSectorTechEffectsResolver } from "./sectorTechEffects";

describe("sector tech effect resolution", () => {
  it("returns the neutral aggregate directly when adjustments are zero", () => {
    const resolver = createSectorTechEffectsResolver({
      techTreesEnabled: false,
      currentYear: 1991,
    });
    const sector = {
      sectorType: "manufacturing",
      strategyId: "standard",
      countryId: "US",
    } as CorporateSector;
    expect(resolver({} as Corporation, sector)).toBe(NEUTRAL_TECH_EFFECTS);
  });
  it("reuses adjusted effects for sectors with identical inputs", () => {
    const context = {
      startingYear: 2027,
      policyByCountry: new Map([["US", { ...NO_TRANSITION_POLICY, carbonPrice: 4 }]]),
      cleanShareByCountry: new Map<string, number>(),
    };
    const resolver = createSectorTechEffectsResolver({
      techTreesEnabled: false,
      currentYear: 2030,
      lookups: { energyTransition: context },
    });
    const corp = {} as Corporation;
    const sector = {
      sectorType: "manufacturing",
      strategyId: "standard",
      countryId: "US",
      capacityVintageYear: 1950,
    } as CorporateSector;
    const expected = withEnergyTransition(
      NEUTRAL_TECH_EFFECTS,
      context,
      sector,
      sector.sectorType,
      2030
    );
    const first = resolver(corp, sector);
    expect(first).toEqual(expected);
    expect(resolver(corp, { ...sector })).toBe(first);
  });
});
