/**
 * Shared assembly for the political-metrics registry, at BOTH scopes.
 *
 * The national loader and the region loader must never disagree about what a
 * law contributes, what the cabinet channel is worth, or how fast a value
 * drifts. Keeping that arithmetic here — rather than copied into each loader —
 * is what makes a future retune of `DRIFT_RATE_PER_TURN` or
 * `CABINET_RESIDUAL_CAP_PER_SOURCE` land on both views at once.
 */

import {
  composeTarget,
  DRIFT_RATE_PER_TURN,
  metricModifierRows,
  REGIONAL_SUPPLEMENT_FACTOR,
  type ModifierRow,
} from "@/lib/politicalLegislation/dynamics";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import { computeLawCost } from "@/lib/politicalLegislation/costEngine";
import type {
  CostAnchorCountryId,
  LawCountryId,
  PoliticalLaw,
} from "@/lib/politicalLegislation/types";
import type { PoliticalMetricsDoc } from "@/lib/db/types/politicalMetrics";
import {
  CABINET_RESIDUAL_CAP_PER_SOURCE,
  CABINET_RESIDUAL_TOTAL_CEILING,
  CABINET_SOURCE_IDS,
  cappedSourceCount,
  type CabinetSourceId,
} from "../cabinetResidual";
import type { PoliticalMetricId } from "../types";

/** One cabinet channel's contribution to a metric. */
export interface CabinetSourceContribution {
  source: CabinetSourceId;
  value: number;
  /** True when this channel sits within 0.01 of its own ceiling (effectively maxed). */
  atCap: boolean;
}

export interface MetricModifiersInfo {
  /** Contributing NATIONAL laws (sorted by points desc; L0 rows omitted). */
  laws: ModifierRow[];
  /**
   * The region's OWN enacted laws, already scaled by
   * REGIONAL_SUPPLEMENT_FACTOR so the rows sum to the supplement the target
   * actually received. Empty at national scope.
   *
   * Scaling here rather than in the UI is deliberate: a row showing the raw
   * ladder points would not add up to the target beside it, and a player
   * reconciling the two would conclude one of them was lying.
   */
  regionalLaws: ModifierRow[];
  /** Structural residual (rounded 0.1). Population-weighted at national scope. */
  residual: number;
  /**
   * Cabinet residual (rounded 0.1): standing contribution of tier settings,
   * ministerial orders and sited estates. This term moves the target the
   * engine drifts toward, so omitting it desyncs the served target from the
   * engine and hides built estates.
   */
  cabinet: number;
  /**
   * The labour-relations channel (the strike/settlement provider). Applied to
   * every region's target by the turn phase and, until now, displayed at
   * neither scope — so a strike wave moved national politics with no traceable
   * cause on any surface.
   */
  labour: number;
  livingConflict?: number;
  /**
   * Which cabinet channels actually contribute, largest first, so a player can
   * see WHICH one is moving the metric rather than one aggregate label
   *. Zero-contribution channels are omitted.
   */
  cabinetBySource: CabinetSourceContribution[];
  /**
   * True when EVERY cabinet channel for this metric sits within 0.01 of
   * ±CABINET_RESIDUAL_CAP_PER_SOURCE. Channels approach the asymptote without
   * touching it, so this means "effectively maxed".
   */
  cabinetAtCap: boolean;
  /** The per-channel cap, so the UI can name the ceiling rather than hard-code it. */
  cabinetCap: number;
  /**
   * Turns for the value to close half the remaining gap at the engine's drift
   * rate. Derived, so it stays true if the rate is retuned.
   */
  driftHalfLifeTurns: number;
  /**
   * The LAW AND STRUCTURE target: composeTarget(national, supplement, residual
   * + cabinet + labour).
   *
   * The turn phase's real target additionally carries `macroTerm` and
   * `engineTerm` (see `turn/politicalMetricsDynamics.ts`), and NEITHER is
   * persisted — both are recomputed each turn from the region's macro doc and
   * the metric engine's political nodes. A read path cannot reproduce them
   * without re-running the engine, so they are excluded here and the UI labels
   * this figure accordingly rather than implying it is the engine's full target.
   */
  target: number;
  /** Drift direction vs the current value (|gap| ≤ 0.1 = flat). */
  direction: "up" | "down" | "flat";
}

/** Turns to close half a gap at `rate` per turn (exponential half-life). */
export function driftHalfLifeTurns(rate: number): number {
  if (rate <= 0 || rate >= 1) return 0;
  return Math.round(Math.log(0.5) / Math.log(1 - rate));
}

/**
 * ONE region's cabinet split for a metric — the per-doc case the national mean
 * is built by weighting.
 *
 * A doc with no per-source split yet (written before the split, or a region the
 * ministerial step has not touched since) falls back to comparing its flat
 * total against the full ceiling, which is the same question.
 */
export function cabinetContributionsFor(
  doc: Pick<PoliticalMetricsDoc, "cabinetResiduals" | "cabinetResidualsBySource">,
  metricId: PoliticalMetricId
): { total: number; saturated: boolean; bySource: CabinetSourceContribution[] } {
  const total = doc.cabinetResiduals?.[metricId] ?? 0;
  const bySourceMap = doc.cabinetResidualsBySource;
  const saturated = bySourceMap
    ? cappedSourceCount(bySourceMap, metricId) >= CABINET_SOURCE_IDS.length
    : Math.abs(total) >= CABINET_RESIDUAL_TOTAL_CEILING - 0.01;
  const bySource: CabinetSourceContribution[] = CABINET_SOURCE_IDS.map((source) => {
    const value = bySourceMap?.[source]?.[metricId] ?? 0;
    return {
      source,
      value: Math.round(value * 10) / 10,
      atCap: Math.abs(value) >= CABINET_RESIDUAL_CAP_PER_SOURCE - 0.01,
    };
  })
    .filter((row) => row.value !== 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  return { total, saturated, bySource };
}

export interface MetricLegislationInfo {
  primary: {
    lawId: string;
    title: string;
    level: number;
    levelName: string;
    /** Annual net (revenue − cost) at the enacted level, local currency. */
    annualNet: number;
  } | null;
  secondaries: Array<{ lawId: string; title: string; level: number; levelName: string }>;
}

/**
 * Relevant Legislation panel data (political-legislation spec §8): each
 * metric's primary law at the GIVEN levels with its annual net, plus the
 * secondaries that touch the metric. Empty map for countries without a
 * new-generation catalog.
 *
 * Pure, and takes `levels` rather than reading them, so the national view can
 * pass the national law book and a region view can pass its own. `fallback`
 * supplies the level for a law the level map does not mention: the national
 * view uses the law's authored baseline, a region uses
 * `regionalDefaultLevel`, which is 0 for a `both` law the region has never
 * legislated on.
 */
export function buildRelevantLegislation(
  // The ANCHOR axis, matching computeLawCost: a unified Germany prices rescoped
  // laws through an anchor without owning a catalogue.
  countryId: CostAnchorCountryId,
  levels: ReadonlyMap<string, number>,
  base: { gdp: number; population: number },
  fallback: (law: PoliticalLaw) => number,
  programCostScale: number | ((law: PoliticalLaw) => number) = 1
): Map<string, MetricLegislationInfo> {
  const map = new Map<string, MetricLegislationInfo>();
  for (const law of getCatalog(countryId)) {
    if (law.kind === "tax" || !law.levels) continue;
    const level = levels.get(law.id) ?? fallback(law);
    const levelName = law.levels[level]?.name ?? "";
    if (law.kind === "primary") {
      const metricId = law.targets[0].metricId;
      const scale = typeof programCostScale === "number" ? programCostScale : programCostScale(law);
      const { net } = computeLawCost(law.levels[level], base, countryId, null, scale);
      const existing = map.get(metricId) ?? { primary: null, secondaries: [] };
      existing.primary = { lawId: law.id, title: law.title, level, levelName, annualNet: net };
      map.set(metricId, existing);
    } else {
      for (const target of law.targets) {
        const existing = map.get(target.metricId) ?? { primary: null, secondaries: [] };
        existing.secondaries.push({ lawId: law.id, title: law.title, level, levelName });
        map.set(target.metricId, existing);
      }
    }
  }
  return map;
}

export interface ModifiersInput {
  countryId: LawCountryId;
  metricId: PoliticalMetricId;
  /** National enacted levels, for the law rows. */
  nationalLevels: ReadonlyMap<string, number>;
  /** Per-law delivered share for national contributions. Missing means 1. */
  nationalContributionMultipliers?: ReadonlyMap<string, number>;
  /** The region's own enacted levels; an EMPTY map at national scope. */
  regionalLevels: ReadonlyMap<string, number>;
  regionalContributionMultipliers?: ReadonlyMap<string, number>;
  nationalPoints: number;
  /** Raw (un-halved) regional ladder points; composeTarget applies the factor. */
  regionalSupplementPoints: number;
  residual: number;
  cabinet: number;
  labour: number;
  livingConflict?: number;
  cabinetBySource: CabinetSourceContribution[];
  cabinetAtCap: boolean;
  /** The value the target is compared against, for `direction`. */
  currentValue: number;
}

export function buildModifiers(input: ModifiersInput): MetricModifiersInfo {
  const laws = metricModifierRows(
    input.countryId,
    input.metricId,
    input.nationalLevels,
    input.nationalContributionMultipliers
  );
  const regionalLaws =
    input.regionalLevels.size > 0
      ? metricModifierRows(
          input.countryId,
          input.metricId,
          input.regionalLevels,
          input.regionalContributionMultipliers
        ).map((row) => ({
          ...row,
          points: row.points * REGIONAL_SUPPLEMENT_FACTOR,
        }))
      : [];
  const target = composeTarget(
    input.nationalPoints,
    input.regionalSupplementPoints,
    input.residual + input.cabinet + input.labour + (input.livingConflict ?? 0)
  );
  const gap = target - input.currentValue;
  return {
    laws,
    regionalLaws,
    residual: Math.round(input.residual * 10) / 10,
    cabinet: Math.round(input.cabinet * 10) / 10,
    labour: Math.round(input.labour * 10) / 10,
    livingConflict: Math.round((input.livingConflict ?? 0) * 10) / 10,
    cabinetBySource: input.cabinetBySource,
    cabinetAtCap: input.cabinetAtCap,
    cabinetCap: CABINET_RESIDUAL_CAP_PER_SOURCE,
    driftHalfLifeTurns: driftHalfLifeTurns(DRIFT_RATE_PER_TURN),
    target: Math.round(target * 10) / 10,
    direction: Math.abs(gap) <= 0.1 ? "flat" : gap > 0 ? "up" : "down",
  };
}
