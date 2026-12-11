import { describe, expect, it } from "vitest";
import type { State } from "@/lib/db/types/state";
import { inferStateSectorSpecialization } from "@/lib/admin/seed/seedStateSectorSpecializations";
import { ukRegions } from "@/lib/countries/uk/data/ukRegions";
import { deRegions } from "@/lib/countries/de/data/deRegions";
import { jpRegions } from "@/lib/countries/jp/data/jpRegions";
import { cnRegions } from "@/lib/countries/cn/data/cnRegions";
import { ieRegions } from "@/lib/countries/ie/data/ieRegions";
import { brRegions } from "@/lib/countries/br/data/brRegions";

const auditedRegions = [
  ...ukRegions,
  ...deRegions,
  ...jpRegions,
  ...cnRegions,
  ...ieRegions,
  ...brRegions,
];

function findRegion(regions: State[], stateId: string): State {
  const region = regions.find((candidate) => candidate._id === stateId);
  if (!region) throw new Error(`Missing region fixture: ${stateId}`);
  return region;
}

describe("seedStateSectorSpecializations", () => {
  it("uses explicit regional specializations outside the US", () => {
    expect(inferStateSectorSpecialization(findRegion(cnRegions, "XB"))).toEqual({
      primary: "energy",
      secondary: "extraction",
    });
    expect(inferStateSectorSpecialization(findRegion(ieRegions, "DUB"))).toEqual({
      primary: "technology",
      secondary: "telecommunications",
    });
    expect(inferStateSectorSpecialization(findRegion(brRegions, "SUDESTE"))).toEqual({
      primary: "financial",
      secondary: "manufacturing",
    });
  });

  it("keeps audited countries from collapsing into one default primary sector", () => {
    const primaryByCountry = new Map<string, Set<string>>();

    for (const region of auditedRegions) {
      const primary = inferStateSectorSpecialization(region).primary;
      const set = primaryByCountry.get(region.countryId) ?? new Set<string>();
      set.add(primary);
      primaryByCountry.set(region.countryId, set);
    }

    for (const [countryId, primaries] of primaryByCountry) {
      expect(primaries.size, countryId).toBeGreaterThanOrEqual(3);
    }
  });
});
