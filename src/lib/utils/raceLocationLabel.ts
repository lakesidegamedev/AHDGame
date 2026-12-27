import { getStateDisplayName } from "@/lib/commodity-map/commodityRegionMappings";
import type { CountryId } from "@/lib/constants/countriesCore";
import { US_STATE_AND_DC_NAMES } from "@/lib/countries/us/data/usStateNames";
import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { RP_MACRO_REGIONS } from "@/lib/world/rp/rpModeManifest";

/** Countries whose region names live outside the shared display table. */
const EXTRA_REGION_NAMES: Partial<Record<CountryId, Readonly<Record<string, string>>>> = {
  US: US_STATE_AND_DC_NAMES,
};

function findRpMacroRegionName(countryId: CountryId, region: string): string | undefined {
  const regions = RP_MACRO_REGIONS[countryId];
  if (!regions) return undefined;
  return regions.find((def) => def.id === region)?.name;
}

/** A region's display name, for example "Ohio" rather than "OH" or "Ukraine" rather than "UKR_ALL". */
export function formatRaceRegion(region: string, countryId: CountryId = "US"): string {
  if (region.toUpperCase() === countryId.toUpperCase()) return "National";
  const macroName = findRpMacroRegionName(countryId, region);
  if (macroName) return macroName;
  return EXTRA_REGION_NAMES[countryId]?.[region] ?? getStateDisplayName(countryId, region);
}

/** "State Senate race in Ohio" or "President race in Ukraine", from raw election type and region ids. */
export function formatRaceInRegion(
  electionType: string,
  region: string,
  countryId: CountryId = "US",
  preset?: string
): string {
  const regionLabel =
    region.toUpperCase() === countryId.toUpperCase()
      ? getCountryDisplayName(countryId, preset)
      : formatRaceRegion(region, countryId);
  return `${formatElectionTypeLabel(electionType, countryId)} race in ${regionLabel}`;
}
