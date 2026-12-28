import type { CountryId } from "@/lib/constants/countries";
import type { Layer1Config } from "@/lib/seeds/stateDemographics";
import type { ResetPresetId } from "@/lib/seeds/presetSelector";
import { selectPresetBundleOptional } from "@/lib/seeds/presetSelector";
// 1979-era census bundles (authored for the 1979 reset).

/** Layer-1 census for countries with their own dimensions (UK/JP/DE/IE/CN/BR). */
export interface IntlRegionCensus {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export type RegionCensus = Layer1Config | IntlRegionCensus;

type PresetBundles = Partial<Record<ResetPresetId, Record<string, RegionCensus>>>;

/**
 * Per-country census bundles keyed by preset. New eras/countries register here.
 * `selectPresetBundle` falls back to `2019-default` when a preset is absent,
 * so a country with only a 2019 bundle never throws for a 1991 world.
 */
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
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
import { SCO_GEOGRAPHY } from "@/lib/countries/sco/geography";
import { WAL_GEOGRAPHY } from "@/lib/countries/wal/geography";
import { BLR_GEOGRAPHY } from "@/lib/countries/blr/geography";
import { UKR_GEOGRAPHY } from "@/lib/countries/ukr/geography";
import { BAL_GEOGRAPHY } from "@/lib/countries/bal/geography";
import { CA_GEOGRAPHY } from "@/lib/countries/ca/geography";
import { QC_GEOGRAPHY } from "@/lib/countries/qc/geography";
import { AB_GEOGRAPHY } from "@/lib/countries/ab/geography";
import { RTX_GEOGRAPHY } from "@/lib/countries/rtx/geography";
import { NEN_GEOGRAPHY } from "@/lib/countries/nen/geography";
import { RCA_GEOGRAPHY } from "@/lib/countries/rca/geography";
import { IN_GEOGRAPHY } from "@/lib/countries/in/geography";
import { AU_GEOGRAPHY } from "@/lib/countries/au/geography";
import { KR_GEOGRAPHY } from "@/lib/countries/kr/geography";
import { TW_GEOGRAPHY } from "@/lib/countries/tw/geography";
import { SA_GEOGRAPHY } from "@/lib/countries/sa/geography";
import { IR_GEOGRAPHY } from "@/lib/countries/ir/geography";
import { MX_GEOGRAPHY } from "@/lib/countries/mx/geography";
import { ZA_GEOGRAPHY } from "@/lib/countries/za/geography";
import { AR_GEOGRAPHY } from "@/lib/countries/ar/geography";
import { GR_GEOGRAPHY } from "@/lib/countries/gr/geography";
import { AT_GEOGRAPHY } from "@/lib/countries/at/geography";
import { FI_GEOGRAPHY } from "@/lib/countries/fi/geography";

export const CENSUS_BUNDLES: Partial<Record<CountryId, PresetBundles>> = {
  PL: PL_GEOGRAPHY.censusBundles,
  CS: CS_GEOGRAPHY.censusBundles,
  HU: HU_GEOGRAPHY.censusBundles,
  RO: RO_GEOGRAPHY.censusBundles,
  BG: BG_GEOGRAPHY.censusBundles,
  YU: YU_GEOGRAPHY.censusBundles,
  // Soviet union republics promoted to their own countries. Unlike the
  // satellites above these carry BOTH Cold-War eras: the 1959 and 1979 all-Union
  // censuses are the best-documented demographic series in the bloc, and the
  // ethnic movement between them (Russification, in-migration to the Baltic
  // cities, the west of Ukraine staying Ukrainian) is a mechanic here rather
  // than flavour, so an era proxy would flatten the thing being modelled.
  UKR: UKR_GEOGRAPHY.censusBundles,
  BLR: BLR_GEOGRAPHY.censusBundles,
  BAL: BAL_GEOGRAPHY.censusBundles,

  US: US_GEOGRAPHY.censusBundles,
  UK: UK_GEOGRAPHY.censusBundles,
  JP: JP_GEOGRAPHY.censusBundles,
  DE: DE_GEOGRAPHY.censusBundles,
  IE: IE_GEOGRAPHY.censusBundles,
  CN: CN_GEOGRAPHY.censusBundles,
  BR: BR_GEOGRAPHY.censusBundles,
  SE: SE_GEOGRAPHY.censusBundles,
  TR: TR_GEOGRAPHY.censusBundles,
  FR: FR_GEOGRAPHY.censusBundles,
  GR: GR_GEOGRAPHY.censusBundles,
  AT: AT_GEOGRAPHY.censusBundles,
  FI: FI_GEOGRAPHY.censusBundles,
  // IT/ES/SU/DD have no authored 1979 census yet; route 1979 to the 1953 bundle as the
  // nearest-era proxy. Without an explicit 1979 entry selectPresetBundle would throw for
  // these (no 2019-default fallback exists), aborting the 1979 reset in seedCohortVectors.
  IT: IT_GEOGRAPHY.censusBundles,
  ES: ES_GEOGRAPHY.censusBundles,
  RU: RU_GEOGRAPHY.censusBundles,
  DD: DD_GEOGRAPHY.censusBundles,
  // 2019-default was missing here even though ngRegionCensusData (the NPC/NBS-based
  // 2019 bundle already used by seeds/international/ng.ts) has existed since NG
  // launched — any full bootstrap/reset to the default preset crashed in
  // seedCohortVectors for every NG state. Wiring gap, not missing data.
  NG: NG_GEOGRAPHY.censusBundles,
  // Seceded nations carry their own per-sub-region census (differentiated from
  // the former UK Scotland/Wales aggregate).
  SCO: SCO_GEOGRAPHY.censusBundles,
  WAL: WAL_GEOGRAPHY.censusBundles,
  CA: CA_GEOGRAPHY.censusBundles,
  QC: QC_GEOGRAPHY.censusBundles,
  AB: AB_GEOGRAPHY.censusBundles,
  RTX: RTX_GEOGRAPHY.censusBundles,
  NEN: NEN_GEOGRAPHY.censusBundles,
  RCA: RCA_GEOGRAPHY.censusBundles,
  IN: IN_GEOGRAPHY.censusBundles,
  AU: AU_GEOGRAPHY.censusBundles,
  KR: KR_GEOGRAPHY.censusBundles,
  TW: TW_GEOGRAPHY.censusBundles,
  SA: SA_GEOGRAPHY.censusBundles,
  IR: IR_GEOGRAPHY.censusBundles,
  MX: MX_GEOGRAPHY.censusBundles,
  ZA: ZA_GEOGRAPHY.censusBundles,
  AR: AR_GEOGRAPHY.censusBundles,
};

import { frRegionCensusData2019 } from "@/lib/countries/fr/data/frRegionCensusData2019";
import { itRegionCensusData2019 } from "@/lib/countries/it/data/itRegionCensusData2019";
import { esRegionCensusData2019 } from "@/lib/countries/es/data/esRegionCensusData2019";
import { grRegionCensusData2019 } from "@/lib/countries/gr/data/grRegionCensusData2019";
import { atRegionCensusData2019 } from "@/lib/countries/at/data/atRegionCensusData2019";
import { fiRegionCensusData2019 } from "@/lib/countries/fi/data/fiRegionCensusData2019";
import { ruRegionCensusData2019 } from "@/lib/countries/ru/data/ruRegionCensusData2019";
import { plRegionCensusData2019 } from "@/lib/countries/pl/data/plRegionCensusData2019";
import { huRegionCensusData2019 } from "@/lib/countries/hu/data/huRegionCensusData2019";
import { roRegionCensusData2019 } from "@/lib/countries/ro/data/roRegionCensusData2019";
import { bgRegionCensusData2019 } from "@/lib/countries/bg/data/bgRegionCensusData2019";

/** 2019-default census bundles for countries whose base census was authored for another era. */
const CENSUS_BUNDLES_2019_EXTRA: Partial<Record<CountryId, Record<string, RegionCensus>>> = {
  FR: frRegionCensusData2019 as Record<string, RegionCensus>,
  IT: itRegionCensusData2019 as Record<string, RegionCensus>,
  ES: esRegionCensusData2019 as Record<string, RegionCensus>,
  GR: grRegionCensusData2019 as Record<string, RegionCensus>,
  AT: atRegionCensusData2019 as Record<string, RegionCensus>,
  FI: fiRegionCensusData2019 as Record<string, RegionCensus>,
  RU: ruRegionCensusData2019 as Record<string, RegionCensus>,
  PL: plRegionCensusData2019 as Record<string, RegionCensus>,
  HU: huRegionCensusData2019 as Record<string, RegionCensus>,
  RO: roRegionCensusData2019 as Record<string, RegionCensus>,
  BG: bgRegionCensusData2019 as Record<string, RegionCensus>,
};

/**
 * Preset-aware Layer-1 census lookup for a region. Returns the per-state record
 * or null (no bundle for the country, or no entry for the state).
 */
export function getRegionCensusData(
  countryId: CountryId,
  stateId: string,
  preset: string | undefined
): RegionCensus | null {
  const resolvedPreset = preset ?? DEFAULT_SEED_PRESET;
  if (resolvedPreset === "2019-default") {
    const extra = CENSUS_BUNDLES_2019_EXTRA[countryId];
    if (extra) return extra[stateId] ?? null;
  }
  const byPreset = CENSUS_BUNDLES[countryId];
  if (!byPreset) return null;
  // Optional on purpose: a country with no census for this preset returns null
  // and seedCohortVectors skips it. The seed contract reports that gap; another
  // preset's census is never substituted.
  const bundle = selectPresetBundleOptional(resolvedPreset, byPreset);
  return bundle?.[stateId] ?? null;
}
