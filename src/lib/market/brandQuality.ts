import { clamp01 } from "@/lib/numeric/rules";
import { EXTRACTABLE_RESOURCES, type CommodityType } from "@/lib/constants/commoditiesCore";

/**
 * Output quality from four production pillars: /reports/brand-loyalty-plan.
 *
 *   quality = 100 · (tech^a · inputs^b · wages^c · operations^d)
 *
 * Weighted geometric mean of four sub-scores in [floor, 1]. Pillars SUBSTITUTE rather than
 * gate: a weak input drags quality down but enough tech, wages or operations pull it back
 * up (a master shop makes good goods from ordinary materials). The small per-sub-score
 * floor keeps one bad pillar from collapsing quality to zero. Tech is weighted highest.
 *
 * Pillars: tech = design & engineering (R&D / tech-node depth); inputs = material quality
 * (lagged avg quality of consumed commodities); wages = workforce skill/morale (vs baseline);
 * operations = process control / QC (logistics-&-operations strength).
 *
 * Raw extraction has no quality, so extractable-only sectors are quality-neutral; their
 * reliability, measured by loyalty, is their quality.
 *
 * Pure: no DB, no clock. The turn layer feeds lagged inputs and persists results.
 */

// ── Weights (sum to 1; tech-led) and bounds ──────────────────────────────────
const QUALITY_WEIGHT_TECH = 0.4;
const QUALITY_WEIGHT_INPUTS = 0.2;
const QUALITY_WEIGHT_WAGES = 0.2;
const QUALITY_WEIGHT_OPERATIONS = 0.2;

/** Share of the blended score each pillar carries. */
export const QUALITY_PILLAR_WEIGHTS = {
  tech: QUALITY_WEIGHT_TECH,
  inputs: QUALITY_WEIGHT_INPUTS,
  wages: QUALITY_WEIGHT_WAGES,
  operations: QUALITY_WEIGHT_OPERATIONS,
} as const;

/** Sub-score floor — no single pillar can drive quality below this share of its term. */
const QUALITY_SUBSCORE_FLOOR = 0.1;

/**
 * rdScore that reads as "par" tech. Calibrated to the live rdScore
 * distribution (p50 below, p90 above): 25 puts the median corp around 0.55
 * and a p90 R&D corp near 1.0, so tech differentiates without crushing the
 * median.
 */
export const QUALITY_TECH_REF = 25;
/**
 * Logistics-&-Operations strength that reads as par operations. Live dist is
 * very skewed (p50≈2.9, p90≈89); 15 puts the median ~0.44 and rewards the
 * heavy operators without flooring everyone else.
 */
export const QUALITY_OPS_REF = 15;
/** How strongly wageLevel above/below 1.0 moves the wage sub-score. */
const QUALITY_WAGE_SLOPE = 0.6;
/** Neutral input quality (0–100) used when a sector has no measurable inputs. */
export const QUALITY_NEUTRAL_INPUT = 50;

/** A pillar sub-score in [floor, 1] from a raw value and its par reference (√, diminishing). */
function pillarScore(value: number, ref: number): number {
  const v = Number.isFinite(value) ? Math.max(0, value) : 0;
  const raw = ref > 0 ? Math.sqrt(v / ref) : 0;
  return Math.max(QUALITY_SUBSCORE_FLOOR, clamp01(raw));
}

export interface SectorQualityInput {
  /** Corp R&D score (tech pillar). */
  techScore: number;
  /** Sector wage level (1.0 = baseline); wages pillar. */
  wageLevel: number;
  /** Corp logistics-&-operations strength; operations pillar. */
  operationsStrength: number;
  /** Lagged avg quality (0–100) of the sector's INPUT commodities; inputs pillar. */
  inputQuality?: number;
  /** The commodities this sector OUTPUTS — used to detect extraction-only sectors. */
  outputCommodities: readonly CommodityType[];
}

const EXTRACTABLE_SET = new Set<string>(EXTRACTABLE_RESOURCES as readonly string[]);

/** True when every output is a raw extractable (no quality dimension). */
export function isExtractionOnly(outputs: readonly CommodityType[]): boolean {
  return outputs.length > 0 && outputs.every((c) => EXTRACTABLE_SET.has(c));
}

/** The four pillar sub-scores behind a quality figure, each 0-100 (one decimal). */
export interface QualityPillars {
  tech: number;
  inputs: number;
  wages: number;
  operations: number;
}

export const QUALITY_PILLAR_KEYS = ["tech", "inputs", "wages", "operations"] as const;
export type QualityPillarKey = (typeof QUALITY_PILLAR_KEYS)[number];

interface PillarFractions {
  tech: number;
  inputs: number;
  wages: number;
  operations: number;
}

function pillarFractions(input: SectorQualityInput): PillarFractions {
  const tech = pillarScore(input.techScore, QUALITY_TECH_REF);
  const ops = pillarScore(input.operationsStrength, QUALITY_OPS_REF);
  // Wages: efficiency-wage — above baseline lifts, below drags, diminishing.
  const wageLevel = Number.isFinite(input.wageLevel) ? input.wageLevel : 1;
  const wage = Math.max(
    QUALITY_SUBSCORE_FLOOR,
    clamp01(0.5 + QUALITY_WAGE_SLOPE * (wageLevel - 1))
  );
  const inputQ = input.inputQuality == null ? QUALITY_NEUTRAL_INPUT : input.inputQuality;
  const inputs = Math.max(QUALITY_SUBSCORE_FLOOR, clamp01(inputQ / 100));
  return { tech, inputs, wages: wage, operations: ops };
}

/**
 * Per-sector output quality, 0–100. Returns null for extraction-only sectors
 * (quality-neutral; excluded from the corp rollup). Pure.
 */
export function computeSectorQuality(input: SectorQualityInput): number | null {
  if (isExtractionOnly(input.outputCommodities)) return null;
  const p = pillarFractions(input);
  const geo =
    Math.pow(p.tech, QUALITY_WEIGHT_TECH) *
    Math.pow(p.inputs, QUALITY_WEIGHT_INPUTS) *
    Math.pow(p.wages, QUALITY_WEIGHT_WAGES) *
    Math.pow(p.operations, QUALITY_WEIGHT_OPERATIONS);

  return Math.round(clamp01(geo) * 1000) / 10; // 0–100, one decimal
}

/**
 * Estimated corp quality after the R&D score changes to `newTechScore`. Every sector shares
 * the corp's tech pillar, so each sector's quality scales by (new pillar / old pillar)^weight
 * and the revenue-weighted rollup scales by the same factor. Other pillars are held fixed.
 */
export function estimateQualityAfterTechScore(
  currentQuality: number,
  currentTechScore: number,
  newTechScore: number
): number {
  const before = pillarScore(currentTechScore, QUALITY_TECH_REF);
  const after = pillarScore(newTechScore, QUALITY_TECH_REF);
  const scaled = currentQuality * Math.pow(after / before, QUALITY_WEIGHT_TECH);
  return Math.round(Math.max(0, Math.min(100, scaled)) * 10) / 10;
}

/** Pillar sub-scores for a sector, 0-100. Null for extraction-only sectors. Pure. */
export function computeSectorQualityPillars(input: SectorQualityInput): QualityPillars | null {
  if (isExtractionOnly(input.outputCommodities)) return null;
  const p = pillarFractions(input);
  const pct = (v: number) => Math.round(v * 1000) / 10;
  return {
    tech: pct(p.tech),
    inputs: pct(p.inputs),
    wages: pct(p.wages),
    operations: pct(p.operations),
  };
}

/**
 * Revenue-weighted mean of sector pillar scores, using the same weights as the
 * quality rollup. Null when the corp has no quality-bearing sectors.
 */
export function rollupCorpPillars(
  sectors: readonly { pillars: QualityPillars | null; revenueWeight: number }[]
): QualityPillars | null {
  let w = 0;
  const acc = { tech: 0, inputs: 0, wages: 0, operations: 0 };
  for (const s of sectors) {
    if (s.pillars == null) continue;
    const weight = Number.isFinite(s.revenueWeight) ? Math.max(0, s.revenueWeight) : 0;
    if (weight <= 0) continue;
    w += weight;
    for (const k of QUALITY_PILLAR_KEYS) acc[k] += weight * s.pillars[k];
  }
  if (w <= 0) return null;
  const mean = (v: number) => Math.round((v / w) * 10) / 10;
  return {
    tech: mean(acc.tech),
    inputs: mean(acc.inputs),
    wages: mean(acc.wages),
    operations: mean(acc.operations),
  };
}

/**
 * Revenue-weighted mean quality across a corp's non-extraction sectors.
 * Returns null when the corp has no quality-bearing sectors.
 */
export function rollupCorpQuality(
  sectors: readonly { quality: number | null; revenueWeight: number }[]
): number | null {
  let w = 0;
  let acc = 0;
  for (const s of sectors) {
    if (s.quality == null) continue;
    const weight = Number.isFinite(s.revenueWeight) ? Math.max(0, s.revenueWeight) : 0;
    if (weight <= 0) continue;
    w += weight;
    acc += weight * s.quality;
  }
  if (w <= 0) return null;
  return Math.round((acc / w) * 10) / 10;
}
