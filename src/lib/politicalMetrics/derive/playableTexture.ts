/**
 * Playable-region texture derivation for the 1953 preset.
 *
 * Playable countries (US/UK/RU/DD) seed from a single NATIONAL baseline per
 * family, so every region would open identical except for the sparse
 * hand-authored REGIONAL_MODIFIERS_1953 table. Replacing those authored levels
 * with deriveCountryBoard output is NOT viable: the derived levels are a
 * mechanical inversion of outcome metrics. So this module keeps the authored
 * LEVEL and derives only the per-region TEXTURE: each region's deviation from
 * its population-weighted country mean per family.
 *
 * Pipeline per country, per family:
 *   1. derive every region's board; families with no derivable source carry
 *      no signal and get deviation 0.
 *   2. subtract the population-weighted country mean, so the texture sums to
 *      zero and the authored national level survives reseeding exactly.
 *   3. zero entries where REGIONAL_MODIFIERS_1953 has a hand-authored value:
 *      deliberate history wins outright. Zeroed cells stay zero through every
 *      later step.
 *   4. center the surviving subset to its own population-weighted zero mean,
 *      then proportionally scale the family vector so the largest deviation is
 *      +/-TEXTURE_BOUND. Scaling, never clamping: clamping would shift the mean.
 *   5. round to 1 decimal and drop exact zeros.
 *
 * OFFLINE USE ONLY. Feeds the codegen script whose output is committed and
 * reviewed, plus the determinism/staleness gate in
 * regionalTexture1953.test.ts. Pure and synchronous: committed seeds in, plain
 * numbers out. Never reads live data.
 */
import { deriveCountryBoard } from "./deriveFamilies";
import { countryLeanFromParties, type CountryLean } from "./countryLean";
import { applyMetricPresetToMetrics, getRegionMetricPresets } from "@/lib/seeds/metricPresets";
import { applyEra1953Adjustments } from "@/lib/countries/us/data/usStateMetricsEra1953";
import { stateMetrics1953 } from "@/lib/countries/us/data/usStateMetrics1953";
import { states1953 } from "@/lib/countries/us/data/usStates1953";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { ukStateMetrics } from "@/lib/countries/uk/data/ukStateMetrics";
import { ukRegions1953 } from "@/lib/countries/uk/data/ukRegions1953";
import { ruStateMetrics } from "@/lib/countries/ru/data/ruStateMetrics";
import { ruRegions1953 } from "@/lib/countries/ru/data/ruRegions1953";
import { ddStateMetrics1953 } from "@/lib/countries/dd/data/ddStateMetrics1953";
import { ddRegions1953 } from "@/lib/countries/dd/data/ddRegions1953";
import { politicalParties } from "@/lib/seeds/reference/politicalParties";
import { ukParties } from "@/lib/countries/uk/data/ukParties";
import { ruParties } from "@/lib/countries/ru/data/ruParties";
import { ddParties } from "@/lib/countries/dd/data/ddParties";
import { deStateMetrics } from "@/lib/countries/de/data/deStateMetrics";
import { deRegions1953 } from "@/lib/countries/de/data/deRegions1953";
import { deParties } from "@/lib/countries/de/data/deParties";
import { jpStateMetrics } from "@/lib/countries/jp/data/jpStateMetrics";
import { jpRegions1953 } from "@/lib/countries/jp/data/jpRegions1953";
import { jpParties } from "@/lib/countries/jp/data/jpParties";
import { cnStateMetrics } from "@/lib/countries/cn/data/cnStateMetrics";
import { cnRegions1953 } from "@/lib/countries/cn/data/cnRegions1953";
import { cnParties } from "@/lib/countries/cn/data/cnParties";
import { REGIONAL_MODIFIERS_1953 } from "../seeds/regionalModifiers1953";
import {
  POLITICAL_METRIC_COUNTRY_IDS,
  type PoliticalMetricId,
  type PoliticalMetricsCountryId,
} from "../types";

/** The only preset this texture is derived for (single-1953-anchor table). */
export const PLAYABLE_TEXTURE_PRESET = "1953-default";
/** In-game year the legacy values are scored against (era-aware bands). */
export const PLAYABLE_TEXTURE_YEAR = 1953;
/** Largest absolute deviation any region may carry, enforced by scaling. */
export const PLAYABLE_TEXTURE_BOUND = 12;

export type RegionTexture = Partial<Record<PoliticalMetricId, number>>;
export type PlayableTexture = Record<PoliticalMetricsCountryId, Record<string, RegionTexture>>;

export interface TextureFamilyDiagnostic {
  familyId: PoliticalMetricId;
  /** max |deviation| before scaling; 0 means the family is uniform. */
  rawMaxAbs: number;
  /** Proportional scale applied (1 = no scaling needed). */
  scale: number;
  /** Regions zeroed because a hand-authored modifier wins there. */
  modifierZeroed: number;
  regionsTextured: number;
}

export interface TextureCountryDiagnostic {
  countryId: PoliticalMetricsCountryId;
  lean: CountryLean | null;
  regions: number;
  /** Families with no derivable source (defense: no legacy layer). */
  unauthored: PoliticalMetricId[];
  /** Families whose derived values actually differ across regions. */
  varyingFamilies: number;
  families: TextureFamilyDiagnostic[];
}

/** `{ category: { metricId: { value } } }` → `{ "category.metricId": value }`. */
function flatten(doc: object): Record<string, number> {
  const flat: Record<string, number> = {};
  for (const [category, metrics] of Object.entries(doc)) {
    if (typeof metrics !== "object" || metrics == null) continue;
    for (const [metricId, mv] of Object.entries(metrics as Record<string, unknown>)) {
      const v = (mv as { value?: number })?.value;
      if (typeof v === "number" && Number.isFinite(v)) flat[`${category}.${metricId}`] = v;
    }
  }
  return flat;
}

const BASE_DOCS: Record<PoliticalMetricsCountryId, readonly StateMetrics[]> = {
  US: stateMetrics1953,
  UK: ukStateMetrics,
  RU: ruStateMetrics,
  DD: ddStateMetrics1953,
  DE: deStateMetrics.filter((m) => deRegions1953.some((r) => r._id === m._id)),
  JP: jpStateMetrics.filter((m) => jpRegions1953.some((r) => r._id === m._id)),
  CN: cnStateMetrics.filter((m) => cnRegions1953.some((r) => r._id === m._id)),
};

const PARTY_ROSTERS: Record<PoliticalMetricsCountryId, readonly unknown[]> = {
  US: politicalParties,
  UK: ukParties,
  RU: ruParties,
  DD: ddParties,
  DE: deParties,
  JP: jpParties,
  CN: cnParties,
};

const REGION_SEEDS: Record<
  PoliticalMetricsCountryId,
  ReadonlyArray<{ _id: string; population?: number }>
> = {
  US: states1953,
  UK: ukRegions1953,
  RU: ruRegions1953,
  DD: ddRegions1953,
  DE: deRegions1953,
  JP: jpRegions1953,
  CN: cnRegions1953,
};

/**
 * Per-country legacy-doc constructors. The UK base bundle needs the seeder's
 * era adjustments applied (as seedUKStateMetrics does); the other bundles
 * already carry them. Keyed record, not a country-literal branch.
 */
const LEGACY_DOC_BUILDERS: Record<PoliticalMetricsCountryId, (raw: StateMetrics) => StateMetrics> =
  {
    US: (raw) => raw,
    UK: applyEra1953Adjustments,
    RU: (raw) => raw,
    DD: (raw) => raw,
    DE: (raw) => raw,
    JP: (raw) => raw,
    CN: (raw) => raw,
  };

/**
 * The authoritative legacy regional seed for one region at 1953-default:
 * the base bundle with the seeder's era adjustments and metric-preset overlay
 * applied, exactly as seedRegionMetrics / seedUKStateMetrics /
 * seedRUStateMetrics / seedDDStateMetrics construct it.
 */
function legacyFlatFor(
  countryId: PoliticalMetricsCountryId,
  raw: StateMetrics
): Record<string, number> {
  let doc = LEGACY_DOC_BUILDERS[countryId](raw);
  const overlay = getRegionMetricPresets(countryId, String(raw._id), PLAYABLE_TEXTURE_PRESET);
  if (overlay) {
    doc = applyMetricPresetToMetrics(doc, overlay);
  }
  return flatten(doc);
}

const round1 = (v: number) => Math.round(v * 10) / 10;

function deriveOneCountry(countryId: PoliticalMetricsCountryId): {
  texture: Record<string, RegionTexture>;
  diagnostic: TextureCountryDiagnostic;
} {
  const lean = countryLeanFromParties(
    PARTY_ROSTERS[countryId] as Parameters<typeof countryLeanFromParties>[0],
    PLAYABLE_TEXTURE_PRESET
  );
  const populations = new Map(REGION_SEEDS[countryId].map((s) => [s._id, s.population ?? 0]));

  // region -> family -> derived board value (only families with a source).
  const derived = new Map<string, Map<PoliticalMetricId, number>>();
  const unauthored = new Set<PoliticalMetricId>();
  for (const raw of BASE_DOCS[countryId]) {
    const regionId = String(raw._id);
    const flat = legacyFlatFor(countryId, raw);
    const board = deriveCountryBoard({
      countryId,
      legacy: flat,
      macro: flat,
      lean,
      year: PLAYABLE_TEXTURE_YEAR,
    });
    for (const u of board.unauthored) unauthored.add(u as PoliticalMetricId);
    // Regions with unauthored families are KEPT: the derived families still
    // carry signal, and the unauthored ones (defense for playables) simply
    // contribute no texture. Dropping the region would discard 56 good
    // families to protect 7 with no signal.
    const byFamily = new Map<PoliticalMetricId, number>();
    for (const [familyId, fam] of Object.entries(board.values)) {
      byFamily.set(familyId as PoliticalMetricId, fam.value);
    }
    derived.set(regionId, byFamily);
  }

  const regionIds = [...derived.keys()];
  const totalPop = regionIds.reduce((n, r) => n + (populations.get(r) ?? 0), 0);
  const weightOf = (r: string) => populations.get(r) ?? 0;
  const weight = totalPop > 0 ? weightOf : () => 1;
  const denom = regionIds.reduce((n, r) => n + weight(r), 0);

  const modifiers = REGIONAL_MODIFIERS_1953[countryId];
  const texture: Record<string, RegionTexture> = {};
  const families: TextureFamilyDiagnostic[] = [];
  let varyingFamilies = 0;

  // Every family derived in EVERY region. A family missing anywhere carries
  // no comparable signal, so it is excluded from texture (deviation 0) rather
  // than averaged against a fabricated zero. Defense never derives for
  // playables (no legacy layer, no playable tier-4 row), so it is absent here.
  const familyRegionCount = new Map<PoliticalMetricId, number>();
  for (const byFamily of derived.values()) {
    for (const fid of byFamily.keys()) {
      familyRegionCount.set(fid, (familyRegionCount.get(fid) ?? 0) + 1);
    }
  }
  const familyIds = new Set<PoliticalMetricId>();
  for (const [fid, n] of familyRegionCount) {
    if (n === regionIds.length) familyIds.add(fid);
    else unauthored.add(fid);
  }
  for (const familyId of [...familyIds].sort()) {
    const raw = regionIds.map((r) => derived.get(r)!.get(familyId) ?? 0);
    const mean = regionIds.reduce((n, r, i) => n + weight(r) * raw[i], 0) / denom;
    if (Math.max(...raw.map((v) => Math.abs(v - mean))) > 1e-9) varyingFamilies++;

    // Hand-authored modifiers win outright: zeroed cells stay exactly zero
    // through every step below, and the centering mean is taken over the
    // surviving subset only. The full-population weighted mean of the emitted
    // vector is still exactly zero (zeroed cells contribute nothing), so the
    // authored national level survives reseeding exactly where texture applies
    // — while a modifier cell carries its deliberate history undiluted.
    const active = regionIds.map((r) => modifiers[r]?.[familyId] === undefined);
    const activeDenom = regionIds.reduce((n, r, i) => n + (active[i] ? weight(r) : 0), 0);
    const subMean =
      activeDenom > 0
        ? regionIds.reduce((n, r, i) => n + (active[i] ? weight(r) * raw[i] : 0), 0) / activeDenom
        : 0;
    const dev = regionIds.map((r, i) => (active[i] ? raw[i] - subMean : 0));
    // Proportional scale to the bound, never a clamp: clamping one tail
    // would shift the zero mean the previous step just fixed (0 * scale is
    // still 0, so zeroed cells are unaffected).
    const maxAbs = Math.max(0, ...dev.map((d) => Math.abs(d)));
    const scale = maxAbs > PLAYABLE_TEXTURE_BOUND ? PLAYABLE_TEXTURE_BOUND / maxAbs : 1;

    const diag: TextureFamilyDiagnostic = {
      familyId,
      rawMaxAbs: round1(Math.max(0, ...regionIds.map((r, i) => Math.abs(raw[i] - mean)))),
      scale: Math.round(scale * 1e6) / 1e6,
      modifierZeroed: active.filter((a) => !a).length,
      regionsTextured: 0,
    };
    regionIds.forEach((r, i) => {
      const v = round1(dev[i] * scale);
      if (v !== 0) {
        (texture[r] ??= {})[familyId] = v;
        diag.regionsTextured++;
      }
    });
    families.push(diag);
  }

  return {
    texture,
    diagnostic: {
      countryId,
      lean,
      regions: regionIds.length,
      unauthored: [...unauthored].sort() as PoliticalMetricId[],
      varyingFamilies,
      families,
    },
  };
}

/**
 * Derive the full 1953 playable-region texture plus per-country diagnostics.
 * Deterministic: sorted family iteration, no randomness, no clock, no I/O.
 */
export function derivePlayableTexture1953(): {
  texture: PlayableTexture;
  diagnostics: TextureCountryDiagnostic[];
} {
  const texture = {} as PlayableTexture;
  const diagnostics: TextureCountryDiagnostic[] = [];
  for (const countryId of POLITICAL_METRIC_COUNTRY_IDS) {
    const { texture: t, diagnostic } = deriveOneCountry(countryId);
    texture[countryId] = t;
    diagnostics.push(diagnostic);
  }
  return { texture, diagnostics };
}
