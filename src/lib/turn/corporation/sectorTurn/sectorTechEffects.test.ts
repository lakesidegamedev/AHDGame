import { withSunsetPenalty } from "@/lib/constants/techTree/sunset";
import { describe, expect, it } from "vitest";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import { corpNodeId, sectorNodeId } from "@/lib/constants/techTree/nodes";
import { getSectorTechEffectsForYear } from "@/lib/techTree/rules/selectors";
import { NEUTRAL_TECH_EFFECTS } from "@/lib/constants/techTree/effects";
import { withEnergyTransition } from "@/lib/energyTransition/policies";
import { NO_TRANSITION_POLICY } from "@/lib/energyTransition/rules";
import { createSectorTechEffectsResolver } from "./sectorTechEffects";
import { legacyTechContextFromLookups } from "./legacyTechContext";

describe("sector tech effect resolution", () => {
  it("checks the entire research list even if a caller reuses the array", () => {
    const currentYear = 2027;
    const resolve = createSectorTechEffectsResolver({ techTreesEnabled: true, currentYear });
    const corporate = corpNodeId("2019", 1);
    const primary = sectorNodeId("energy", "2019", 1);
    const ids = [primary, corporate];
    const corp = { type: "energy", unlockedTechNodeIds: ids } as Corporation;
    const sector = { sectorType: "energy", strategyId: "standard" } as CorporateSector;
    const original = resolve(corp, sector);
    ids[0] = corporate;
    const changed = resolve({ ...corp }, sector);
    expect(changed).not.toEqual(original);
    expect(changed).toEqual(
      getSectorTechEffectsForYear(
        corp,
        sector.sectorType,
        currentYear,
        legacyTechContextFromLookups({})
      )
    );
    expect(resolve({ ...corp, unlockedTechNodeIds: [primary, corporate] }, sector)).toBe(original);
    expect(resolve({ ...corp, unlockedTechNodeIds: [corporate] }, sector)).toBe(changed);
  });

  it("still applies method sunset costs without an energy transition", () => {
    const currentYear = 2042;
    const resolve = createSectorTechEffectsResolver({ techTreesEnabled: true, currentYear });
    const corp = { type: "energy", unlockedTechNodeIds: [corpNodeId("2019", 1)] } as Corporation;
    const sector = { sectorType: "energy", strategyId: "standard" } as CorporateSector;
    const base = getSectorTechEffectsForYear(
      corp,
      sector.sectorType,
      currentYear,
      legacyTechContextFromLookups({})
    );
    const expected = withSunsetPenalty(base, sector.sectorType, sector.strategyId, currentYear);
    expect(expected).not.toEqual(base);
    expect(resolve(corp, sector)).toEqual(expected);
    expect(resolve(corp, { ...sector, countryId: "US", capacityVintageYear: 1950 })).toEqual(
      expected
    );
  });

  it("shares immutable base effects across corporations with the same tech set", () => {
    const currentYear = 2027;
    const resolve = createSectorTechEffectsResolver({ techTreesEnabled: true, currentYear });
    const corporate = corpNodeId("2019", 1);
    const primary = sectorNodeId("energy", "2019", 1);
    const corp = { type: "energy", unlockedTechNodeIds: [corporate, primary] } as Corporation;
    const equivalent = { ...corp, unlockedTechNodeIds: [primary, corporate, primary] };
    const sector = { sectorType: "energy", strategyId: "standard" } as CorporateSector;
    const base = resolve(corp, sector);
    expect(base).toEqual(
      getSectorTechEffectsForYear(
        corp,
        sector.sectorType,
        currentYear,
        legacyTechContextFromLookups({})
      )
    );
    expect(resolve(equivalent, sector)).toBe(base);
    expect(Object.isFrozen(base)).toBe(true);
    expect(Object.isFrozen(base.inputRateMult)).toBe(true);
    expect(Object.isFrozen(base.outputRateMult)).toBe(true);
    expect(resolve({ ...corp, unlockedTechNodeIds: [corporate] }, sector)).not.toEqual(base);
    expect(resolve({ ...corp, frontierProgrammes: { input: 1, output: 1 } }, sector)).not.toEqual(
      base
    );
    expect(resolve({ ...corp, frontierMethods: { example: "winner" } }, sector)).not.toEqual(base);
    expect(resolve(corp, { ...sector, sectorType: "retail" })).not.toEqual(base);
    const later = createSectorTechEffectsResolver({ techTreesEnabled: true, currentYear: 2045 });
    expect(later(corp, sector)).not.toEqual(base);
  });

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
    expect(resolver({ ...corp }, { ...sector })).toBe(first);
    for (const other of [
      { ...sector, countryId: "UK" as const },
      { ...sector, capacityVintageYear: 2029 },
    ]) {
      expect(resolver(corp, other)).toEqual(
        withEnergyTransition(NEUTRAL_TECH_EFFECTS, context, other, other.sectorType, 2030)
      );
      expect(resolver(corp, other)).not.toEqual(first);
    }
  });
});
