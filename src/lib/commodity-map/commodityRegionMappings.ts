/**
 * Maps state/region IDs to their parent country, and maps ISO numeric
 * country codes to our internal CountryId.
 *
 * This is the single source of truth for commodity map geography.
 */

import { compactRegionCode, type CountryId } from "@/lib/constants/countriesCore";
import type { State } from "@/lib/db/types/state";
import { frRegions } from "@/lib/countries/fr/data/frRegions";
import { itRegions } from "@/lib/countries/it/data/itRegions";
import { esRegions } from "@/lib/countries/es/data/esRegions";
import { seRegions } from "@/lib/countries/se/data/seRegions";
import { trRegions } from "@/lib/countries/tr/data/trRegions";
import { grRegions } from "@/lib/countries/gr/data/grRegions";
import { atRegions } from "@/lib/countries/at/data/atRegions";
import { fiRegions } from "@/lib/countries/fi/data/fiRegions";
import { huRegions } from "@/lib/countries/hu/data/huRegions";
import { plRegions } from "@/lib/countries/pl/data/plRegions";
import { roRegions } from "@/lib/countries/ro/data/roRegions";
import { yuRegions } from "@/lib/countries/yu/data/yuRegions";
import { bgRegions } from "@/lib/countries/bg/data/bgRegions";
import { csRegions } from "@/lib/countries/cs/data/csRegions";
import { blrRegions } from "@/lib/countries/blr/data/blrRegions";
import { balRegions } from "@/lib/countries/bal/data/balRegions";
import { RU_REGION_NAMES } from "@/lib/countries/ru/data/ruRegionNames";
import { ukrRegions2027 } from "@/lib/countries/ukr/data/ukrRegions2027";
import { ngRegions } from "@/lib/countries/ng/data/ngRegions";
import { ddRegions } from "@/lib/countries/dd/data/ddRegions";
import { JP_IDENTITY } from "@/lib/countries/jp/identity";
import { UK_IDENTITY } from "@/lib/countries/uk/identity";
import { DE_IDENTITY } from "@/lib/countries/de/identity";
import { CN_IDENTITY } from "@/lib/countries/cn/identity";
import { IE_IDENTITY } from "@/lib/countries/ie/identity";
import { BR_IDENTITY } from "@/lib/countries/br/identity";

// ISO-numeric ⇄ CountryId now live in the neutral countryIso module so non-commodity
// surfaces (e.g. the IntOrg world map) can reuse them without depending on this file.
export { ISO_NUMERIC_TO_COUNTRY, COUNTRY_TO_ISO_NUMERIC } from "@/lib/constants/countryIso";
import { CA_IDENTITY } from "@/lib/countries/ca/identity";
import { IN_IDENTITY } from "@/lib/countries/in/identity";
import { AU_IDENTITY } from "@/lib/countries/au/identity";
import { KR_IDENTITY } from "@/lib/countries/kr/identity";
import { TW_IDENTITY } from "@/lib/countries/tw/identity";
import { SA_IDENTITY } from "@/lib/countries/sa/identity";
import { IR_IDENTITY } from "@/lib/countries/ir/identity";
import { MX_IDENTITY } from "@/lib/countries/mx/identity";
import { ZA_IDENTITY } from "@/lib/countries/za/identity";
import { AR_IDENTITY } from "@/lib/countries/ar/identity";

/**
 * Display names for state/region IDs, scoped by country.
 *
 * Keyed by countryId because some IDs collide across countries — e.g. DE's HB
 * (Bremen) and CN's HB (Huabei). Lookups must therefore disambiguate by
 * country; see `getStateDisplayName(countryId, stateId)`.
 */
export const STATE_DISPLAY_NAMES: Partial<Record<CountryId, Record<string, string>>> = {
  UK: UK_IDENTITY.stateDisplayNames,
  JP: JP_IDENTITY.stateDisplayNames,
  DE: DE_IDENTITY.stateDisplayNames,
  IE: IE_IDENTITY.stateDisplayNames,
  CA: CA_IDENTITY.stateDisplayNames,
  IN: IN_IDENTITY.stateDisplayNames,
  AU: AU_IDENTITY.stateDisplayNames,
  KR: KR_IDENTITY.stateDisplayNames,
  TW: TW_IDENTITY.stateDisplayNames,
  SA: SA_IDENTITY.stateDisplayNames,
  IR: IR_IDENTITY.stateDisplayNames,
  MX: MX_IDENTITY.stateDisplayNames,
  ZA: ZA_IDENTITY.stateDisplayNames,
  AR: AR_IDENTITY.stateDisplayNames,
  BR: BR_IDENTITY.stateDisplayNames,
  CN: CN_IDENTITY.stateDisplayNames,
  RU: RU_REGION_NAMES,
  // The prefixed-region countries derive their tables from the seed rosters
  // below - no hand-maintained copies to drift.
  ...Object.fromEntries(
    (
      [
        frRegions,
        itRegions,
        esRegions,
        seRegions,
        trRegions,
        grRegions,
        atRegions,
        fiRegions,
        huRegions,
        plRegions,
        roRegions,
        yuRegions,
        bgRegions,
        csRegions,
        blrRegions,
        balRegions,
        ukrRegions2027,
        ngRegions,
        ddRegions,
      ] as State[][]
    ).map((regions) => [
      regions[0].countryId,
      Object.fromEntries(regions.map((r) => [r._id, r.name])),
    ])
  ),
};

/** Countries that have subnational SVG maps available */
export const COUNTRIES_WITH_REGION_MAPS: Set<CountryId> = new Set(["US", "UK", "JP", "DE"]);

/**
 * Group an array of state IDs by their parent country using the provided mapping.
 */
export function groupStatesByCountry(
  stateIds: string[],
  stateCountryMap: Map<string, CountryId> | Record<string, string>
): Record<CountryId, string[]> {
  const groups: Record<string, string[]> = {};
  const lookup =
    stateCountryMap instanceof Map
      ? (id: string) => stateCountryMap.get(id)
      : (id: string) => stateCountryMap[id];
  for (const id of stateIds) {
    const country = lookup(id);
    if (!country) continue;
    if (!groups[country]) groups[country] = [];
    groups[country].push(id);
  }
  return groups as Record<CountryId, string[]>;
}

/**
 * Get display label for a state ID, scoped by country.
 *
 * US states just use their 2-letter code (no entry needed); other countries
 * return a friendly name from the per-country table above. Falls back to the
 * raw stateId when no entry exists.
 *
 * `countryId` is required because some IDs collide across countries (DE HB
 * = Bremen, CN HB = Huabei). Callers without country context must establish
 * one before resolving the display name.
 */
export function getStateDisplayName(countryId: CountryId, stateId: string): string {
  // Last-resort fallback compacts a prefixed id (HU_BUD → BUD) rather than
  // leaking the raw composite key into display copy.
  return STATE_DISPLAY_NAMES[countryId]?.[stateId] ?? compactRegionCode(countryId, stateId);
}
