/**
 * Era-authored region bundles, and the count derived from them.
 *
 * Kept separate from `seedDiagnostic/expectations.ts` to break an import cycle:
 * that module pulls in `seededCountryIdsForPreset` -> `seedCountryGameStates`
 * -> the readiness contract, which reaches back for a region count. Nothing
 * here needs any of that, so both sides can depend on this module.
 */
import { unionRepublicsIn } from "@/lib/countries/ru/data/coldWarRepublicAggregation";
import type { CountryId } from "@/lib/constants/countries";
import { DEFAULT_LEGACY_COUNTRY_ID } from "@/lib/constants/countries";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import type { ResetPresetId } from "@/lib/seeds/presetSelector";
import { selectStatesBundleForPreset } from "@/lib/admin/seed/seedStates";
import type { State } from "@/lib/db/types/state";
import { JP_GEOGRAPHY } from "@/lib/countries/jp/geography";
import { UK_GEOGRAPHY } from "@/lib/countries/uk/geography";
import { DE_GEOGRAPHY } from "@/lib/countries/de/geography";
import { CN_GEOGRAPHY } from "@/lib/countries/cn/geography";
import { IE_GEOGRAPHY } from "@/lib/countries/ie/geography";
import { NG_GEOGRAPHY } from "@/lib/countries/ng/geography";
import { BR_GEOGRAPHY } from "@/lib/countries/br/geography";
import { YU_GEOGRAPHY } from "@/lib/countries/yu/geography";
import { BG_GEOGRAPHY } from "@/lib/countries/bg/geography";
import { RO_GEOGRAPHY } from "@/lib/countries/ro/geography";
import { HU_GEOGRAPHY } from "@/lib/countries/hu/geography";
import { CS_GEOGRAPHY } from "@/lib/countries/cs/geography";
import { PL_GEOGRAPHY } from "@/lib/countries/pl/geography";
import { CA_GEOGRAPHY } from "@/lib/countries/ca/geography";
import { FR_GEOGRAPHY } from "@/lib/countries/fr/geography";
import { IT_GEOGRAPHY } from "@/lib/countries/it/geography";
import { ES_GEOGRAPHY } from "@/lib/countries/es/geography";
import { SE_GEOGRAPHY } from "@/lib/countries/se/geography";
import { TR_GEOGRAPHY } from "@/lib/countries/tr/geography";
import { GR_GEOGRAPHY } from "@/lib/countries/gr/geography";
import { AT_GEOGRAPHY } from "@/lib/countries/at/geography";
import { FI_GEOGRAPHY } from "@/lib/countries/fi/geography";
import { UKR_GEOGRAPHY } from "@/lib/countries/ukr/geography";
import { IN_GEOGRAPHY } from "@/lib/countries/in/geography";
import { AU_GEOGRAPHY } from "@/lib/countries/au/geography";
import { KR_GEOGRAPHY } from "@/lib/countries/kr/geography";
import { TW_GEOGRAPHY } from "@/lib/countries/tw/geography";
import { SA_GEOGRAPHY } from "@/lib/countries/sa/geography";
import { IR_GEOGRAPHY } from "@/lib/countries/ir/geography";
import { MX_GEOGRAPHY } from "@/lib/countries/mx/geography";
import { ZA_GEOGRAPHY } from "@/lib/countries/za/geography";
import { AR_GEOGRAPHY } from "@/lib/countries/ar/geography";
import { RU_GEOGRAPHY } from "@/lib/countries/ru/geography";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import {
  MODERN_2019_NATIONALS,
  modernRegions2019,
  type Modern2019CountryId,
} from "@/lib/seeds/reference/modernRegions2019";

export const FULL_ERA_REGION_BUNDLES: Partial<
  Record<CountryId, Partial<Record<ResetPresetId, State[]>>>
> = {
  DE: DE_GEOGRAPHY.regionBundles,
  JP: JP_GEOGRAPHY.regionBundles,
  BR: BR_GEOGRAPHY.regionBundles,
  UK: UK_GEOGRAPHY.regionBundles,
  CN: CN_GEOGRAPHY.regionBundles,
  IE: IE_GEOGRAPHY.regionBundles,
  NG: NG_GEOGRAPHY.regionBundles,
  RU: RU_GEOGRAPHY.regionBundles,
  PL: PL_GEOGRAPHY.regionBundles,
  CS: CS_GEOGRAPHY.regionBundles,
  HU: HU_GEOGRAPHY.regionBundles,
  RO: RO_GEOGRAPHY.regionBundles,
  BG: BG_GEOGRAPHY.regionBundles,
  YU: YU_GEOGRAPHY.regionBundles,
  CA: CA_GEOGRAPHY.regionBundles,
  FR: FR_GEOGRAPHY.regionBundles,
  IT: IT_GEOGRAPHY.regionBundles,
  ES: ES_GEOGRAPHY.regionBundles,
  SE: SE_GEOGRAPHY.regionBundles,
  TR: TR_GEOGRAPHY.regionBundles,
  GR: GR_GEOGRAPHY.regionBundles,
  AT: AT_GEOGRAPHY.regionBundles,
  FI: FI_GEOGRAPHY.regionBundles,
  UKR: UKR_GEOGRAPHY.regionBundles,
  IN: IN_GEOGRAPHY.regionBundles,
  AU: AU_GEOGRAPHY.regionBundles,
  KR: KR_GEOGRAPHY.regionBundles,
  TW: TW_GEOGRAPHY.regionBundles,
  SA: SA_GEOGRAPHY.regionBundles,
  IR: IR_GEOGRAPHY.regionBundles,
  MX: MX_GEOGRAPHY.regionBundles,
  ZA: ZA_GEOGRAPHY.regionBundles,
  AR: AR_GEOGRAPHY.regionBundles,
};

/**
 * Era-authored region count for a country, or null when no dedicated region
 * bundle is registered (caller should use a presence/sanity check).
 */
/**
 * The era region bundle a country seeds for a preset, or null when it has none.
 *
 * Exposed so callers that need the region ROWS (S4 sums `houseDistricts`, the
 * third authority on chamber size) do not have to re-import all seven era
 * modules and re-derive the preset mapping.
 */
export function regionBundleFor(countryId: CountryId, preset: string): State[] | null {
  if (preset === "2019-default" && countryId in MODERN_2019_NATIONALS)
    return modernRegions2019(countryId as Modern2019CountryId);
  const maps = FULL_ERA_REGION_BUNDLES[countryId];
  if (!maps) return null;
  const resolvedPreset =
    preset === "empty" || preset === "2019-no-parties" ? "2019-default" : preset;
  return maps[resolvedPreset as ResetPresetId] ?? maps["2019-default"] ?? null;
}

export function expectedRegionCount(
  countryId: CountryId,
  preset: string,
  ruColdWarRepublicRegions = false
): number | null {
  if (
    ruColdWarRepublicRegions &&
    countryHasFeature("ruAdmin", countryId) &&
    (preset === "1953-default" || preset === "1979-default")
  ) {
    const rows = RU_GEOGRAPHY.regionBundles[preset];
    return rows
      ? rows.filter((row) => !NATIONAL_SCOPE_IDS.has(String(row._id))).length +
          unionRepublicsIn(preset).length
      : null;
  }
  if (preset === "2019-default" && countryId in MODERN_2019_NATIONALS)
    return modernRegions2019(countryId as Modern2019CountryId).length;
  if (countryId === DEFAULT_LEGACY_COUNTRY_ID) {
    const bundle = selectStatesBundleForPreset(preset);
    return bundle.filter(
      (s) => s.countryId === DEFAULT_LEGACY_COUNTRY_ID && !NATIONAL_SCOPE_IDS.has(String(s._id))
    ).length;
  }
  const maps = FULL_ERA_REGION_BUNDLES[countryId];
  if (!maps) return null;
  const resolvedPreset =
    preset === "empty" || preset === "2019-no-parties" ? "2019-default" : preset;
  const bundle = maps[resolvedPreset as ResetPresetId] ?? maps["2019-default"];
  if (!bundle) return null;
  return bundle.filter((s) => !NATIONAL_SCOPE_IDS.has(String(s._id))).length;
}
