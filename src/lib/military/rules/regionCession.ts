import type { CountryId } from "@/lib/constants/countriesCoreTables";

export class RegionCessionRejected extends Error {}

export interface RegionCessionTerms {
  regionId: string;
  cedingCountry: CountryId;
  receivingCountry: CountryId;
}

export interface RegionCessionGeography {
  regions: readonly { id: string; countryId: CountryId }[];
  borderingRegionIds: readonly string[];
  capitalRegionId: string | null;
}

export function validateRegionCessionGeography(
  terms: RegionCessionTerms,
  geography: RegionCessionGeography
): { ok: true } | { ok: false; error: string } {
  const { regionId, cedingCountry, receivingCountry } = terms;
  const holdings = geography.regions.filter((region) => region.countryId === cedingCountry);
  if (!holdings.some((region) => region.id === regionId)) {
    return { ok: false, error: "The country ceding this region must still own it." };
  }
  if (holdings.length === 1) {
    return { ok: false, error: "A country cannot cede its last region." };
  }
  if (
    !geography.capitalRegionId ||
    !holdings.some((region) => region.id === geography.capitalRegionId)
  ) {
    return { ok: false, error: "The ceding country's capital could not be verified." };
  }
  if (regionId === geography.capitalRegionId) {
    return { ok: false, error: "A country cannot cede its capital region." };
  }

  const neighbors = new Set(geography.borderingRegionIds);
  if (
    !geography.regions.some(
      (region) => region.countryId === receivingCountry && neighbors.has(region.id)
    )
  ) {
    return {
      ok: false,
      error: "The region must share a land border with territory the receiving country owns.",
    };
  }
  return { ok: true };
}
