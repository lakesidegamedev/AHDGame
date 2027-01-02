import type { RegionMode } from "@/lib/world/rp/rpModeManifest";

/** Regions the game seeds with no governor or legislature of their own. */
const REGIONS_WITHOUT_LOCAL_GOVERNMENT: Readonly<Record<string, readonly string[]>> = {
  US: ["DC"],
};

export function regionHasNoLocalGovernment(countryId: string, regionId: string): boolean {
  return REGIONS_WITHOUT_LOCAL_GOVERNMENT[countryId]?.includes(regionId) ?? false;
}

/**
 * Region count as players know it: the US is 50 states and DC, not 51 states.
 * A world that groups them into macro-regions has no separate DC to set apart.
 */
export function regionCountLabel(
  countryId: string,
  count: number,
  plural: string,
  regionMode?: RegionMode
): string {
  if (regionMode === "rp") return `${count} ${count === 1 ? "region" : "regions"}`;
  const districts = REGIONS_WITHOUT_LOCAL_GOVERNMENT[countryId] ?? [];
  if (districts.length && count > districts.length)
    return `${count - districts.length} ${plural.toLowerCase()} and ${districts.join(", ")}`;
  return `${count} ${plural.toLowerCase()}`;
}

/** The country's one-line description. Macro-region worlds do not have 50 states to describe. */
export function regionalDescriptor(descriptor: string, regionMode?: RegionMode): string {
  return regionMode === "rp"
    ? descriptor.replace("50 states and the District of Columbia", "four regions")
    : descriptor;
}
