import type { CountryId } from "@/lib/constants/countries";
import type { MetricCategoryId, StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import { selectPresetBundleOptional } from "@/lib/seeds/presetSelector";
import type { ResetPresetId } from "@/lib/seeds/presetSelector";
import { type MetricPresetBundle } from "@/lib/countries/ie/data/ieMetricPresets";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { JP_GEOGRAPHY } from "@/lib/countries/jp/geography";
import { US_GEOGRAPHY } from "@/lib/countries/us/geography";
import { UK_GEOGRAPHY } from "@/lib/countries/uk/geography";
import { DE_GEOGRAPHY } from "@/lib/countries/de/geography";
import { CN_GEOGRAPHY } from "@/lib/countries/cn/geography";
import { IE_GEOGRAPHY } from "@/lib/countries/ie/geography";
import { RU_GEOGRAPHY } from "@/lib/countries/ru/geography";
import { NG_GEOGRAPHY } from "@/lib/countries/ng/geography";
import { BR_GEOGRAPHY } from "@/lib/countries/br/geography";
import { FR_GEOGRAPHY } from "@/lib/countries/fr/geography";
import { IT_GEOGRAPHY } from "@/lib/countries/it/geography";
import { ES_GEOGRAPHY } from "@/lib/countries/es/geography";
import { SE_GEOGRAPHY } from "@/lib/countries/se/geography";
import { TR_GEOGRAPHY } from "@/lib/countries/tr/geography";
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

export type { MetricPresetBundle };
type PresetBundles = Partial<Record<ResetPresetId, MetricPresetBundle>>;

/**
 * Country → preset → { regionId → { metricPath → value } } overlays for the new ROOT
 * metrics. Mirrors POPULATION_ANCHOR_BUNDLES (populationAnchors.ts). A preset without its
 * own overlay gets none. Countries register here as their presets are authored.
 */
export const METRIC_PRESET_BUNDLES: Partial<Record<CountryId, PresetBundles>> = {
  IE: IE_GEOGRAPHY.metricPresets,
  DE: DE_GEOGRAPHY.metricPresets,
  JP: JP_GEOGRAPHY.metricPresets,
  BR: BR_GEOGRAPHY.metricPresets,
  CN: CN_GEOGRAPHY.metricPresets,
  NG: NG_GEOGRAPHY.metricPresets,
  IT: IT_GEOGRAPHY.metricPresets,
  UK: UK_GEOGRAPHY.metricPresets,
  US: US_GEOGRAPHY.metricPresets,
  // RU (USSR) only exists in the 1953/1979 presets; its base metric bundle is
  // authored as ~1979 values, so only 1953 needs an overlay. No 2019 bundle →
  // `selectPresetBundleOptional` returns undefined (no overlay) for other eras.
  RU: RU_GEOGRAPHY.metricPresets,
  // FR/ES/SE/TR base metric bundles are authored on ~1979 values; without a
  // 1953 overlay `getRegionMetricPresets` returns null and seeders keep modern
  // life expectancy / literacy / urbanization. Same gap class as RU above.
  FR: FR_GEOGRAPHY.metricPresets,
  ES: ES_GEOGRAPHY.metricPresets,
  SE: SE_GEOGRAPHY.metricPresets,
  TR: TR_GEOGRAPHY.metricPresets,
  // AT/FI/GR base metric bundles are authored on ~1979 values; without a 1953
  // overlay `getRegionMetricPresets` returns null and seeders keep modern life
  // expectancy / literacy / urbanization. Same gap class as FR/ES/SE/TR above.
  AT: AT_GEOGRAPHY.metricPresets,
  FI: FI_GEOGRAPHY.metricPresets,
  GR: GR_GEOGRAPHY.metricPresets,
  CA: CA_GEOGRAPHY.metricPresets,
  IN: IN_GEOGRAPHY.metricPresets,
  AU: AU_GEOGRAPHY.metricPresets,
  KR: KR_GEOGRAPHY.metricPresets,
  TW: TW_GEOGRAPHY.metricPresets,
  SA: SA_GEOGRAPHY.metricPresets,
  IR: IR_GEOGRAPHY.metricPresets,
  MX: MX_GEOGRAPHY.metricPresets,
  ZA: ZA_GEOGRAPHY.metricPresets,
  AR: AR_GEOGRAPHY.metricPresets,
};

import { frMetricPresets2019 } from "@/lib/countries/fr/data/frMetricPresets2019";
import { itMetricPresets2019 } from "@/lib/countries/it/data/itMetricPresets2019";
import { esMetricPresets2019 } from "@/lib/countries/es/data/esMetricPresets2019";
import { seMetricPresets2019 } from "@/lib/countries/se/data/seMetricPresets2019";
import { grMetricPresets2019 } from "@/lib/countries/gr/data/grMetricPresets2019";
import { atMetricPresets2019 } from "@/lib/countries/at/data/atMetricPresets2019";
import { fiMetricPresets2019 } from "@/lib/countries/fi/data/fiMetricPresets2019";

/** 2019-default metric overlays for countries whose base metrics are another era. */
const METRIC_PRESETS_2019_EXTRA: Partial<Record<CountryId, MetricPresetBundle>> = {
  FR: frMetricPresets2019,
  IT: itMetricPresets2019,
  ES: esMetricPresets2019,
  SE: seMetricPresets2019,
  GR: grMetricPresets2019,
  AT: atMetricPresets2019,
  FI: fiMetricPresets2019,
};

/**
 * Per-region metric-value overlay for a reset preset; null when the preset has no overlay
 * for the country or the region has no entry.
 * Applied by the per-country seeder AFTER `applyEra1991Adjustments`.
 */
export function getRegionMetricPresets(
  countryId: CountryId,
  regionId: string,
  preset: string | undefined
): Record<string, number> | null {
  const resolvedPreset = preset ?? DEFAULT_SEED_PRESET;
  if (resolvedPreset === "2019-default") {
    const extra = METRIC_PRESETS_2019_EXTRA[countryId];
    if (extra) return extra[regionId] ?? null;
  }
  const byPreset = METRIC_PRESET_BUNDLES[countryId];
  if (!byPreset) return null;
  const bundle = selectPresetBundleOptional(resolvedPreset, byPreset);
  return bundle?.[regionId] ?? null;
}

/**
 * Overlay an authored preset (metricPath → value) onto a `StateMetrics` doc, writing
 * each value into its `{ value }` wrapper (preserving any existing `trend`). Returns a
 * clone; the original is untouched. No-op for 2019 (presets derive from the seed).
 */
const METRIC_SECTIONS = {
  economic: true,
  education: true,
  healthcare: true,
  infrastructure: true,
  publicSafety: true,
  environment: true,
  social: true,
  governance: true,
  population: true,
  mediaInformation: true,
} satisfies Record<MetricCategoryId, true>;

function isMetricSection(key: string): key is MetricCategoryId {
  return Object.hasOwn(METRIC_SECTIONS, key);
}

export function applyMetricPresetToMetrics(
  metrics: StateMetrics,
  overlay: Record<string, number>
): StateMetrics {
  const next = structuredClone(metrics);
  for (const [path, value] of Object.entries(overlay)) {
    const [cat, id] = path.split(".");
    if (!isMetricSection(cat)) continue;
    const category: Record<string, StateMetricValue | undefined> = next[cat];
    if (category) category[id] = { ...(category[id] ?? {}), value };
  }
  return next;
}

/**
 * Overlay an authored preset onto a `StateMetricBaseline` doc (raw numbers, not `{ value }`),
 * so a 1991 world's decay targets match its authored metric values — otherwise the seeded
 * 1991 metrics would decay back toward the 2019-shaped baseline. No-op for 2019.
 */
export function applyMetricPresetToBaseline(
  baseline: StateMetricBaseline,
  overlay: Record<string, number>
): StateMetricBaseline {
  const next = structuredClone(baseline);
  const b = next.baselines;
  for (const [path, value] of Object.entries(overlay)) {
    const [cat, id] = path.split(".");
    b[cat] = { ...(b[cat] ?? {}) };
    b[cat][id] = value;
  }
  return next;
}
