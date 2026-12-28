/**
 * Layer 1A: Pure Political Legislation cost-vs-outcome ROI grid.
 * Joins computeLawCost() directly to lawTargets() and driftStep() across
 * every country, program law, and discrete level transition L0..L4.
 */

import { COST_INCOME_ANCHORS } from "@/lib/politicalLegislation/costAnchors";
import { baselineLevelFor, getCatalog } from "@/lib/politicalLegislation/catalog";
import { computeLawCost, type FiscalBase } from "@/lib/politicalLegislation/costEngine";
import { driftStep, lawTargets } from "@/lib/politicalLegislation/dynamics";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import type { PoliticalMetricCategoryId } from "@/lib/politicalMetrics/types";
import {
  classifyCrossCountrySkewFlags,
  classifyLawStepFlags,
  type BalanceFlag,
  type CrossCountrySkewRow,
  type PrimaryCostEntry,
} from "./redFlags";

interface CountryAuditInput {
  countryId: LawCountryId;
  base: FiscalBase;
  incomeBandIndex?: number;
  programCostScale?: number;
}

export interface CatalogAuditInput {
  countries: readonly CountryAuditInput[];
  year: number;
  category?: PoliticalMetricCategoryId;
  horizons?: readonly number[];
}

interface LawStepRoiRow {
  countryId: LawCountryId;
  lawId: string;
  title: string;
  kind: "primary" | "secondary";
  category: PoliticalMetricCategoryId;
  primaryMetricId: string;
  baselineLevel: number;
  fromLevel: number;
  toLevel: number;
  fromCost: number;
  toCost: number;
  stepCost: number;
  stepRevenue: number;
  stepNetCost: number;
  stepCostPctGdp: number;
  stepNetCostPctGdp: number;
  stepPoints: number;
  costPctGdpPerPoint: number | null;
  costPerPointRatioVsPrev: number | null;
  realizedPointsByHorizon: Record<number, number>;
  incomeBandIndex: number;
}

interface CountryAuditSummary {
  countryId: LawCountryId;
  gdp: number;
  population: number;
  incomeBandIndex: number;
  lawsAudited: number;
  stepsAudited: number;
  flagCounts: { critical: number; warn: number; info: number };
  medianCostPctGdpPerPoint: number | null;
}

export interface CatalogAuditReport {
  year: number;
  horizons: number[];
  countriesAudited: number;
  lawsAudited: number;
  steps: LawStepRoiRow[];
  countrySummaries: CountryAuditSummary[];
  worstMarginalRoi: LawStepRoiRow[];
  bestMarginalRoi: LawStepRoiRow[];
  crossCountrySkew: CrossCountrySkewRow[];
  flags: BalanceFlag[];
}

/**
 * Estimates an era-consistent incomeBandIndex relative to COST_INCOME_ANCHORS,
 * which are calibrated to 0.7 x historical GDP per capita (1953 for most
 * countries, 2027 for CA). Keeps incomeCostFraction proportional across eras.
 */
export function computeEraIncomeBandIndex(countryId: LawCountryId, base: FiscalBase): number {
  const anchor = COST_INCOME_ANCHORS[countryId];
  if (!(anchor > 0) || !(base.gdp > 0) || !(base.population > 0)) return 1;
  const gdpPerCapita = base.gdp / base.population;
  const ratio = (0.7 * gdpPerCapita) / anchor;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

function sumTargetPoints(countryId: string, lawId: string, level: number): number {
  if (level <= 0) return 0;
  const map = lawTargets(countryId, new Map([[lawId, level]]));
  let total = 0;
  for (const val of Object.values(map)) total += val;
  return total;
}

function realizedPointsAtHorizons(
  targetPoints: number,
  horizons: readonly number[]
): Record<number, number> {
  const sorted = [...new Set(horizons.filter((h) => h >= 0))].sort((a, b) => a - b);
  const maxHorizon = sorted[sorted.length - 1] ?? 0;
  const out: Record<number, number> = {};
  let value = 0;
  const wanted = new Set(sorted);
  if (wanted.has(0)) out[0] = 0;
  for (let t = 1; t <= maxHorizon; t++) {
    value = driftStep(value, targetPoints);
    if (wanted.has(t)) out[t] = value;
  }
  return out;
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function runPoliticalLawRoiAudit(input: CatalogAuditInput): CatalogAuditReport {
  const horizons = [...(input.horizons ?? [24, 60, 120])];
  const steps: LawStepRoiRow[] = [];
  const flags: BalanceFlag[] = [];
  const countrySummaries: CountryAuditSummary[] = [];
  const primaryEntries: PrimaryCostEntry[] = [];
  let totalLaws = 0;

  for (const country of input.countries) {
    const { countryId, base } = country;
    const gdp = base.gdp;
    const incomeBandIndex = country.incomeBandIndex ?? computeEraIncomeBandIndex(countryId, base);
    const costScale = country.programCostScale ?? 1;
    const catalog = getCatalog(countryId, input.year).filter(
      (law) =>
        law.kind !== "tax" &&
        Boolean(law.levels) &&
        (input.category == null || law.category === input.category)
    );

    const countryCostPerPt: number[] = [];
    let countryFlagCritical = 0;
    let countryFlagWarn = 0;
    let countryFlagInfo = 0;
    let countrySteps = 0;

    for (const law of catalog) {
      if (law.kind === "tax" || !law.levels) continue;
      totalLaws++;
      const baselineLevel = baselineLevelFor(law, input.year);
      const primaryMetricId = law.targets[0]?.metricId ?? law.id;

      const levelFiscals = law.levels.map((lvl) =>
        computeLawCost(lvl, base, countryId, incomeBandIndex, costScale)
      );
      const levelPoints = [0, 1, 2, 3, 4].map((lvl) => sumTargetPoints(countryId, law.id, lvl));

      if (law.kind === "primary" && gdp > 0) {
        const fullCostPctGdp = (levelFiscals[4].cost - levelFiscals[0].cost) / gdp;
        const fullPts = levelPoints[4] - levelPoints[0];
        if (fullCostPctGdp > 0 && fullPts > 0) {
          primaryEntries.push({
            metricId: primaryMetricId,
            countryId,
            lawId: law.id,
            costPctGdpPerPoint: fullCostPctGdp / fullPts,
          });
        }
      }

      let prevCostPerPoint: number | null = null;
      for (let lvl = 1; lvl <= 4; lvl++) {
        const fromFiscal = levelFiscals[lvl - 1];
        const toFiscal = levelFiscals[lvl];
        const stepCost = toFiscal.cost - fromFiscal.cost;
        const stepRevenue = toFiscal.revenue - fromFiscal.revenue;
        const stepNetCost = stepCost - stepRevenue;
        const stepCostPctGdp = gdp > 0 ? stepCost / gdp : 0;
        const stepNetCostPctGdp = gdp > 0 ? stepNetCost / gdp : 0;
        const stepPoints = levelPoints[lvl] - levelPoints[lvl - 1];
        const costPctGdpPerPoint =
          stepPoints > 0 && stepCostPctGdp >= 0 ? stepCostPctGdp / stepPoints : null;
        const costPerPointRatioVsPrev =
          costPctGdpPerPoint !== null && prevCostPerPoint !== null && prevCostPerPoint > 1e-9
            ? costPctGdpPerPoint / prevCostPerPoint
            : null;

        const rowFlags = classifyLawStepFlags({
          countryId,
          lawId: law.id,
          fromLevel: lvl - 1,
          toLevel: lvl,
          stepCostPctGdp,
          stepNetCostPctGdp,
          stepPoints,
          costPctGdpPerPoint,
          costPerPointRatioVsPrev,
        });
        for (const f of rowFlags) {
          flags.push(f);
          if (f.severity === "critical") countryFlagCritical++;
          else if (f.severity === "warn") countryFlagWarn++;
          else countryFlagInfo++;
        }

        if (costPctGdpPerPoint !== null && costPctGdpPerPoint > 0) {
          countryCostPerPt.push(costPctGdpPerPoint);
          prevCostPerPoint = costPctGdpPerPoint;
        }

        steps.push({
          countryId,
          lawId: law.id,
          title: law.title,
          kind: law.kind,
          category: law.category,
          primaryMetricId,
          baselineLevel,
          fromLevel: lvl - 1,
          toLevel: lvl,
          fromCost: fromFiscal.cost,
          toCost: toFiscal.cost,
          stepCost,
          stepRevenue,
          stepNetCost,
          stepCostPctGdp,
          stepNetCostPctGdp,
          stepPoints,
          costPctGdpPerPoint,
          costPerPointRatioVsPrev,
          realizedPointsByHorizon: realizedPointsAtHorizons(stepPoints, horizons),
          incomeBandIndex,
        });
        countrySteps++;
      }
    }

    countrySummaries.push({
      countryId,
      gdp: base.gdp,
      population: base.population,
      incomeBandIndex,
      lawsAudited: catalog.length,
      stepsAudited: countrySteps,
      flagCounts: {
        critical: countryFlagCritical,
        warn: countryFlagWarn,
        info: countryFlagInfo,
      },
      medianCostPctGdpPerPoint: computeMedian(countryCostPerPt),
    });
  }

  const skew = classifyCrossCountrySkewFlags(primaryEntries);
  flags.push(...skew.flags);

  const scoredSteps = steps.filter(
    (s) => s.costPctGdpPerPoint !== null && s.costPctGdpPerPoint > 0
  );
  const worstMarginalRoi = [...scoredSteps]
    .sort((a, b) => (b.costPctGdpPerPoint ?? 0) - (a.costPctGdpPerPoint ?? 0))
    .slice(0, 15);
  const bestMarginalRoi = [...scoredSteps]
    .sort((a, b) => (a.costPctGdpPerPoint ?? 0) - (b.costPctGdpPerPoint ?? 0))
    .slice(0, 15);

  return {
    year: input.year,
    horizons,
    countriesAudited: input.countries.length,
    lawsAudited: totalLaws,
    steps,
    countrySummaries,
    worstMarginalRoi,
    bestMarginalRoi,
    crossCountrySkew: skew.rows,
    flags,
  };
}
