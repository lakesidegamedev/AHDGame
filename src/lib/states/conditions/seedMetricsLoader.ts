import type { CountryId } from "@/lib/constants/countries";
import { DEFAULT_LEGACY_COUNTRY_ID } from "@/lib/constants/countries";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { applyMetricPresetToMetrics, getRegionMetricPresets } from "@/lib/seeds/metricPresets";
import { stateMetrics } from "@/lib/countries/us/data/usStateMetrics";
import { applyEra1991Adjustments } from "@/lib/countries/us/data/usStateMetrics1991";
import { apply1991IncomeVintage } from "@/lib/seeds/reference/income1991";
import { stateMetrics1991 } from "@/lib/countries/us/data/usStateMetrics1991";
import { JP_GEOGRAPHY } from "@/lib/countries/jp/geography";
import { US_GEOGRAPHY } from "@/lib/countries/us/geography";
import { UK_GEOGRAPHY } from "@/lib/countries/uk/geography";
import { DE_GEOGRAPHY } from "@/lib/countries/de/geography";
import { CN_GEOGRAPHY } from "@/lib/countries/cn/geography";
import { IE_GEOGRAPHY } from "@/lib/countries/ie/geography";
import { RU_GEOGRAPHY } from "@/lib/countries/ru/geography";
import { DD_GEOGRAPHY } from "@/lib/countries/dd/geography";
import { NG_GEOGRAPHY } from "@/lib/countries/ng/geography";
import { BR_GEOGRAPHY } from "@/lib/countries/br/geography";
import { FR_GEOGRAPHY } from "@/lib/countries/fr/geography";
import { IT_GEOGRAPHY } from "@/lib/countries/it/geography";
import { ES_GEOGRAPHY } from "@/lib/countries/es/geography";
import { SE_GEOGRAPHY } from "@/lib/countries/se/geography";
import { TR_GEOGRAPHY } from "@/lib/countries/tr/geography";
import { PL_GEOGRAPHY } from "@/lib/countries/pl/geography";
import { HU_GEOGRAPHY } from "@/lib/countries/hu/geography";
import { RO_GEOGRAPHY } from "@/lib/countries/ro/geography";
import { YU_GEOGRAPHY } from "@/lib/countries/yu/geography";
import { BG_GEOGRAPHY } from "@/lib/countries/bg/geography";
import { CS_GEOGRAPHY } from "@/lib/countries/cs/geography";
import { BLR_GEOGRAPHY } from "@/lib/countries/blr/geography";
import { BAL_GEOGRAPHY } from "@/lib/countries/bal/geography";
import { GR_GEOGRAPHY } from "@/lib/countries/gr/geography";
import { AT_GEOGRAPHY } from "@/lib/countries/at/geography";
import { FI_GEOGRAPHY } from "@/lib/countries/fi/geography";
import { CA_GEOGRAPHY } from "@/lib/countries/ca/geography";
import { IN_GEOGRAPHY } from "@/lib/countries/in/geography";
import { AU_GEOGRAPHY } from "@/lib/countries/au/geography";
import { KR_GEOGRAPHY } from "@/lib/countries/kr/geography";
import { TW_GEOGRAPHY } from "@/lib/countries/tw/geography";
import { SA_GEOGRAPHY } from "@/lib/countries/sa/geography";
import { IR_GEOGRAPHY } from "@/lib/countries/ir/geography";
import { MX_GEOGRAPHY } from "@/lib/countries/mx/geography";
import { ZA_GEOGRAPHY } from "@/lib/countries/za/geography";
import { AR_GEOGRAPHY } from "@/lib/countries/ar/geography";
import { frStateMetrics2027 } from "@/lib/countries/fr/data/frStateMetrics2027";
import { plStateMetrics2027 } from "@/lib/countries/pl/data/plStateMetrics2027";
import { ruStateMetrics2027 } from "@/lib/countries/ru/data/ruStateMetrics2027";
import { seStateMetrics2027 } from "@/lib/countries/se/data/seStateMetrics2027";
import { huStateMetrics2027 } from "@/lib/countries/hu/data/huStateMetrics2027";
import { roStateMetrics2027 } from "@/lib/countries/ro/data/roStateMetrics2027";
import { bgStateMetrics2027 } from "@/lib/countries/bg/data/bgStateMetrics2027";
import { ukrStateMetrics2027 } from "@/lib/countries/ukr/data/ukrStateMetrics2027";

// Seceded nations (SCO/WAL) have no static seed bundle — their metrics are
// fanned out from the UK aggregate at secession — and UKR's regions are a
// deferred build, so this is a partial map.

/** Countries whose 2027 opening is authored as a direct metrics bundle, not a base+overlay. */
const RAW_BUNDLES_2027: Partial<Record<CountryId, StateMetrics[]>> = {
  FR: frStateMetrics2027,
  PL: plStateMetrics2027,
  RU: ruStateMetrics2027,
  SE: seStateMetrics2027,
  UKR: ukrStateMetrics2027,
  BG: bgStateMetrics2027,
  RO: roStateMetrics2027,
  HU: huStateMetrics2027,
};

export const RAW_BUNDLES: Partial<Record<CountryId, StateMetrics[]>> = {
  US: US_GEOGRAPHY.rawMetrics,
  UK: UK_GEOGRAPHY.rawMetrics,
  DE: DE_GEOGRAPHY.rawMetrics,
  JP: JP_GEOGRAPHY.rawMetrics,
  IE: IE_GEOGRAPHY.rawMetrics,
  CA: CA_GEOGRAPHY.rawMetrics,
  IN: IN_GEOGRAPHY.rawMetrics,
  AU: AU_GEOGRAPHY.rawMetrics,
  KR: KR_GEOGRAPHY.rawMetrics,
  TW: TW_GEOGRAPHY.rawMetrics,
  SA: SA_GEOGRAPHY.rawMetrics,
  IR: IR_GEOGRAPHY.rawMetrics,
  MX: MX_GEOGRAPHY.rawMetrics,
  ZA: ZA_GEOGRAPHY.rawMetrics,
  AR: AR_GEOGRAPHY.rawMetrics,
  BR: BR_GEOGRAPHY.rawMetrics,
  CN: CN_GEOGRAPHY.rawMetrics,
  NG: NG_GEOGRAPHY.rawMetrics,
  HU: HU_GEOGRAPHY.rawMetrics, // coming-soon: no state metrics seeded yet
  PL: PL_GEOGRAPHY.rawMetrics,
  RO: RO_GEOGRAPHY.rawMetrics,
  YU: YU_GEOGRAPHY.rawMetrics,
  BG: BG_GEOGRAPHY.rawMetrics,
  BLR: BLR_GEOGRAPHY.rawMetrics,
  CS: CS_GEOGRAPHY.rawMetrics,
  BAL: BAL_GEOGRAPHY.rawMetrics,
  RU: RU_GEOGRAPHY.rawMetrics,
  FR: FR_GEOGRAPHY.rawMetrics,
  IT: IT_GEOGRAPHY.rawMetrics,
  ES: ES_GEOGRAPHY.rawMetrics,
  SE: SE_GEOGRAPHY.rawMetrics,
  TR: TR_GEOGRAPHY.rawMetrics,
  DD: DD_GEOGRAPHY.rawMetrics,
  GR: GR_GEOGRAPHY.rawMetrics,
  AT: AT_GEOGRAPHY.rawMetrics,
  FI: FI_GEOGRAPHY.rawMetrics,
};

/**
 * Load region metrics as they exist after seeding (era adjustments + preset overlay).
 * Mirrors per-country seedRegionMetrics paths for audits and tests.
 */
export function loadSeededStateMetrics(countryId: CountryId, preset: string): StateMetrics[] {
  const is1991 = preset === "1991-default";
  let bundle: StateMetrics[];

  if (countryId === DEFAULT_LEGACY_COUNTRY_ID) {
    bundle = is1991 ? stateMetrics1991 : stateMetrics;
  } else {
    const raw =
      (preset === "2027-default" ? RAW_BUNDLES_2027[countryId] : undefined) ??
      RAW_BUNDLES[countryId] ??
      [];
    bundle = is1991
      ? raw.map((m) => apply1991IncomeVintage(countryId, applyEra1991Adjustments(m)))
      : raw;
  }

  return bundle.map((raw) => {
    const regionId = String(raw._id);
    const overlay = getRegionMetricPresets(countryId, regionId, preset);
    const metrics = overlay ? applyMetricPresetToMetrics(raw, overlay) : raw;
    return { ...metrics, countryId };
  });
}
