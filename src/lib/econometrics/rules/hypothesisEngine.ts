/**
 * Layer 3: General-purpose econometric hypothesis testing engine.
 * Supports OLS, one-way/two-way Panel Fixed Effects, Difference-in-Differences,
 * and quadratic Dose-Response curves with automatic confounding and ROI verdicts.
 */

import type { BalanceFlag } from "./redFlags";
import {
  differenceInDifferences,
  fixedEffectsRegression,
  mean,
  olsRegression,
  pearsonCorrelation,
  quantile,
  type DidObservation,
  type PanelObservation,
  type RegressionTerm,
} from "./statistics";

export interface PanelRow {
  entityId: string;
  countryId?: string;
  turn: number;
  treated?: boolean;
  metrics: Record<string, number>;
}

export type HypothesisMethod = "ols" | "panel_fe" | "did" | "dose_response";

export interface HypothesisSpec {
  x: string;
  y: string;
  controls?: readonly string[];
  method: HypothesisMethod;
  lag?: number;
  twoWayFe?: boolean;
  treatmentTurn?: number;
  expectedDirection?: "positive" | "negative" | "any";
  costMetric?: string;
  label?: string;
}

type HypothesisVerdict =
  "supported" | "weak_or_diminishing" | "null_or_noise" | "inverted" | "confounded";

interface DoseResponseSummary {
  xSquaredCoef: number;
  xSquaredPValue: number;
  turningPointX: number | null;
  diminishingReturns: boolean;
  slopeAtQ25: number;
  slopeAtQ50: number;
  slopeAtQ75: number;
}

export interface HypothesisResult {
  label: string;
  method: HypothesisMethod;
  x: string;
  y: string;
  controls: string[];
  lag: number;
  n: number;
  rSquared: number;
  rawCorrelation: number | null;
  primaryEstimate: number;
  stdError: number;
  tStat: number;
  pValue: number;
  ci95: [number, number];
  elasticityAtMean: number | null;
  costPerUnitOutcome: number | null;
  terms: RegressionTerm[];
  doseResponse?: DoseResponseSummary;
  did?: {
    att: number;
    controlPre: number;
    controlPost: number;
    treatedPre: number;
    treatedPost: number;
    preTrendWarning: boolean;
    preTrendSlopeDiff: number | null;
    preTrendPValue: number | null;
  };
  verdict: HypothesisVerdict;
  interpretation: string;
  flags: BalanceFlag[];
}

interface AlignedSample {
  entityId: string;
  turn: number;
  treated: boolean;
  x: number;
  y: number;
  controls: number[];
  cost?: number;
}

function alignLagSamples(rows: readonly PanelRow[], spec: HypothesisSpec): AlignedSample[] {
  const lag = Math.max(0, Math.floor(spec.lag ?? 0));
  const controls = spec.controls ?? [];
  const byEntity = new Map<string, PanelRow[]>();
  for (const row of rows) {
    const list = byEntity.get(row.entityId) ?? [];
    list.push(row);
    byEntity.set(row.entityId, list);
  }

  const samples: AlignedSample[] = [];
  for (const [entityId, entityRows] of byEntity) {
    const sorted = [...entityRows].sort((a, b) => a.turn - b.turn);
    const byTurn = new Map<number, PanelRow>();
    for (const r of sorted) byTurn.set(r.turn, r);

    for (const base of sorted) {
      const target = lag === 0 ? base : byTurn.get(base.turn + lag);
      if (!target) continue;
      const xVal = base.metrics[spec.x];
      const yVal = target.metrics[spec.y];
      if (!Number.isFinite(xVal) || !Number.isFinite(yVal)) continue;
      const controlVals: number[] = [];
      let valid = true;
      for (const c of controls) {
        const cv = base.metrics[c];
        if (!Number.isFinite(cv)) {
          valid = false;
          break;
        }
        controlVals.push(cv);
      }
      if (!valid) continue;
      const costVal = spec.costMetric ? base.metrics[spec.costMetric] : undefined;
      samples.push({
        entityId,
        turn: base.turn,
        treated: Boolean(base.treated),
        x: xVal,
        y: yVal,
        controls: controlVals,
        cost: Number.isFinite(costVal) ? costVal : undefined,
      });
    }
  }
  return samples;
}

function matchesExpected(estimate: number, expected: HypothesisSpec["expectedDirection"]): boolean {
  if (!expected || expected === "any") return true;
  return expected === "positive" ? estimate > 0 : estimate < 0;
}

function determineVerdict(params: {
  estimate: number;
  pValue: number;
  rawCorrelation: number | null;
  expected: HypothesisSpec["expectedDirection"];
  diminishingReturns: boolean;
  hasControls: boolean;
  isConfoundedBySignFlip: boolean;
  preTrendWarning: boolean;
}): HypothesisVerdict {
  const sig = params.pValue < 0.05;
  if (params.preTrendWarning) return "confounded";
  if (params.isConfoundedBySignFlip && sig) {
    return matchesExpected(params.estimate, params.expected) ? "confounded" : "inverted";
  }
  if (!sig) {
    if (
      params.hasControls &&
      params.rawCorrelation !== null &&
      Math.abs(params.rawCorrelation) >= 0.35
    ) {
      return "confounded";
    }
    return "null_or_noise";
  }
  if (!matchesExpected(params.estimate, params.expected)) {
    return "inverted";
  }
  if (params.diminishingReturns) return "weak_or_diminishing";
  return "supported";
}

function buildInterpretation(res: {
  x: string;
  y: string;
  method: HypothesisMethod;
  verdict: HypothesisVerdict;
  primaryEstimate: number;
  pValue: number;
  elasticityAtMean: number | null;
  rawCorrelation: number | null;
  doseResponse?: DoseResponseSummary;
  preTrendWarning?: boolean;
}): string {
  const dir = res.primaryEstimate >= 0 ? "increases" : "decreases";
  const elast =
    res.elasticityAtMean !== null ? ` (elasticity ${res.elasticityAtMean.toFixed(3)})` : "";
  const pStr = res.pValue < 0.001 ? "<0.001" : res.pValue.toFixed(3);
  if (res.verdict === "null_or_noise") {
    return `No statistically reliable effect of ${res.x} on ${res.y} via ${res.method} (coef=${res.primaryEstimate.toFixed(4)}, p=${pStr}).`;
  }
  if (res.verdict === "confounded") {
    if (res.preTrendWarning) {
      return `DiD estimate shows ${res.y} shifts by ${res.primaryEstimate.toFixed(4)} (p=${pStr}), but pre-treatment trends diverge (confounded).`;
    }
    return `Raw correlation (${(res.rawCorrelation ?? 0).toFixed(3)}) disagrees with the controlled ${res.method} effect (${res.primaryEstimate.toFixed(4)}, p=${pStr}); omitted variables confounded the naive link.`;
  }
  if (res.verdict === "inverted") {
    return `Opposite of expected direction: +1 ${res.x} ${dir} ${res.y} by ${Math.abs(res.primaryEstimate).toFixed(4)}${elast}, p=${pStr}.`;
  }
  if (res.verdict === "weak_or_diminishing" && res.doseResponse) {
    return `Significant link with diminishing returns: slope softens from ${res.doseResponse.slopeAtQ25.toFixed(3)} (Q25) to ${res.doseResponse.slopeAtQ75.toFixed(3)} (Q75), p=${pStr}${elast}.`;
  }
  return `Supported: +1 unit of ${res.x} ${dir} ${res.y} by ${Math.abs(res.primaryEstimate).toFixed(4)}${elast}, p=${pStr}.`;
}

export function testHypothesis(rows: readonly PanelRow[], spec: HypothesisSpec): HypothesisResult {
  const controls = [...(spec.controls ?? [])];
  const lag = Math.max(0, Math.floor(spec.lag ?? 0));
  const label = spec.label ?? `${spec.x} -> ${spec.y} (${spec.method})`;
  const samples = alignLagSamples(rows, spec);
  if (samples.length < 4) {
    throw new Error(`Insufficient aligned observations (${samples.length}) for ${label}`);
  }

  const xs = samples.map((s) => s.x);
  const ys = samples.map((s) => s.y);
  const rawCorrelation = pearsonCorrelation(xs, ys);
  const meanX = mean(xs);
  const meanY = mean(ys);
  const flags: BalanceFlag[] = [];

  if (spec.method === "did") {
    const turns = samples.map((s) => s.turn);
    const treatmentTurn = spec.treatmentTurn ?? quantile(turns, 0.5);
    const didObs: DidObservation[] = samples.map((s) => ({
      entityId: s.entityId,
      turn: s.turn,
      treated: s.treated,
      post: s.turn >= treatmentTurn,
      y: s.y,
    }));
    const didRes = differenceInDifferences(didObs);
    const elasticityAtMean =
      meanX !== 0 && meanY !== 0 && Number.isFinite(didRes.att)
        ? (didRes.att * meanX) / meanY
        : null;
    const verdict = determineVerdict({
      estimate: didRes.att,
      pValue: didRes.pValue,
      rawCorrelation,
      expected: spec.expectedDirection,
      diminishingReturns: false,
      hasControls: true,
      isConfoundedBySignFlip: false,
      preTrendWarning: didRes.preTrendWarning,
    });
    if (verdict === "confounded" || verdict === "null_or_noise") {
      flags.push({
        severity: didRes.preTrendWarning ? "warn" : "info",
        code: "CONFOUNDED_OR_INSIGNIFICANT",
        subject: label,
        metric: spec.y,
        summary: didRes.preTrendWarning
          ? "Pre-treatment trends differ between treated and control groups."
          : `DiD effect not significant (p=${didRes.pValue.toFixed(3)}).`,
        details: {
          att: didRes.att,
          pValue: didRes.pValue,
          preTrendWarning: didRes.preTrendWarning,
        },
      });
    }
    const interpretation = buildInterpretation({
      x: spec.x,
      y: spec.y,
      method: spec.method,
      verdict,
      primaryEstimate: didRes.att,
      pValue: didRes.pValue,
      elasticityAtMean,
      rawCorrelation,
      preTrendWarning: didRes.preTrendWarning,
    });
    return {
      label,
      method: spec.method,
      x: spec.x,
      y: spec.y,
      controls,
      lag,
      n: didRes.n,
      rSquared: didRes.rSquared,
      rawCorrelation,
      primaryEstimate: didRes.att,
      stdError: didRes.stdError,
      tStat: didRes.tStat,
      pValue: didRes.pValue,
      ci95: didRes.ci95,
      elasticityAtMean,
      costPerUnitOutcome: null,
      terms: [
        {
          name: "did_att",
          estimate: didRes.att,
          stdError: didRes.stdError,
          tStat: didRes.tStat,
          pValue: didRes.pValue,
          ci95: didRes.ci95,
        },
      ],
      did: {
        att: didRes.att,
        controlPre: didRes.controlPre,
        controlPost: didRes.controlPost,
        treatedPre: didRes.treatedPre,
        treatedPost: didRes.treatedPost,
        preTrendWarning: didRes.preTrendWarning,
        preTrendSlopeDiff: didRes.preTrendSlopeDiff,
        preTrendPValue: didRes.preTrendPValue,
      },
      verdict,
      interpretation,
      flags,
    };
  }

  let doseResponse: DoseResponseSummary | undefined;
  let rSquared = 0;
  let terms: RegressionTerm[] = [];
  let primaryTerm: RegressionTerm;

  if (spec.method === "panel_fe") {
    const feRows: PanelObservation[] = samples.map((s) => ({
      entityId: s.entityId,
      turn: s.turn,
      y: s.y,
      x: [s.x, ...s.controls],
    }));
    const fe = fixedEffectsRegression(feRows, {
      featureNames: [spec.x, ...controls],
      twoWay: spec.twoWayFe,
    });
    rSquared = fe.withinRSquared;
    terms = fe.terms;
    primaryTerm = fe.terms[0];
  } else if (spec.method === "dose_response") {
    const fit = olsRegression(
      ys,
      samples.map((s) => [s.x, s.x * s.x, ...s.controls]),
      [spec.x, `${spec.x}^2`, ...controls],
      true
    );
    rSquared = fit.rSquared;
    terms = fit.terms;
    const b1Term = fit.terms[1];
    const b2Term = fit.terms[2];
    const q25 = quantile(xs, 0.25);
    const q50 = quantile(xs, 0.5);
    const q75 = quantile(xs, 0.75);
    const b1 = b1Term.estimate;
    const b2 = b2Term.estimate;
    const slopeAt = (val: number) => b1 + 2 * b2 * val;
    const slopeAtQ25 = slopeAt(q25);
    const slopeAtQ50 = slopeAt(q50);
    const slopeAtQ75 = slopeAt(q75);
    const turningPointX = Math.abs(b2) > 1e-12 ? -b1 / (2 * b2) : null;
    const diminishingReturns =
      b2Term.pValue < 0.1 && Math.abs(slopeAtQ75) < Math.abs(slopeAtQ25) * 0.75;
    doseResponse = {
      xSquaredCoef: b2,
      xSquaredPValue: b2Term.pValue,
      turningPointX,
      diminishingReturns,
      slopeAtQ25,
      slopeAtQ50,
      slopeAtQ75,
    };
    primaryTerm = {
      ...b1Term,
      name: `${spec.x} (marginal@median)`,
      estimate: slopeAtQ50,
    };
  } else {
    const fit = olsRegression(
      ys,
      samples.map((s) => [s.x, ...s.controls]),
      [spec.x, ...controls],
      true
    );
    rSquared = fit.rSquared;
    terms = fit.terms;
    primaryTerm = fit.terms[1];
  }

  const elasticityAtMean =
    meanX !== 0 && meanY !== 0 && Number.isFinite(primaryTerm.estimate)
      ? (primaryTerm.estimate * meanX) / meanY
      : null;

  const isConfoundedBySignFlip =
    rawCorrelation !== null &&
    Math.abs(rawCorrelation) >= 0.15 &&
    rawCorrelation * primaryTerm.estimate < 0;

  let costPerUnitOutcome: number | null = null;
  if (spec.costMetric) {
    const costSamples = samples.filter((s) => s.cost !== undefined);
    if (costSamples.length >= 4 && Math.abs(primaryTerm.estimate) > 1e-12) {
      const avgCostPerX =
        mean(costSamples.map((s) => s.cost as number)) / Math.max(1e-9, Math.abs(meanX));
      costPerUnitOutcome = avgCostPerX / Math.abs(primaryTerm.estimate);
    }
  }

  const verdict = determineVerdict({
    estimate: primaryTerm.estimate,
    pValue: primaryTerm.pValue,
    rawCorrelation,
    expected: spec.expectedDirection,
    diminishingReturns: Boolean(doseResponse?.diminishingReturns),
    hasControls: controls.length > 0 || spec.method === "panel_fe",
    isConfoundedBySignFlip,
    preTrendWarning: false,
  });

  if (verdict === "confounded" || verdict === "null_or_noise" || verdict === "inverted") {
    flags.push({
      severity: verdict === "inverted" ? "critical" : "warn",
      code: verdict === "inverted" ? "NEGATIVE_OR_INVERTED" : "CONFOUNDED_OR_INSIGNIFICANT",
      subject: label,
      metric: spec.y,
      summary:
        verdict === "inverted"
          ? `Estimated slope (${primaryTerm.estimate.toFixed(4)}) opposes expected direction (${spec.expectedDirection}).`
          : verdict === "confounded"
            ? `Raw r=${(rawCorrelation ?? 0).toFixed(3)} differs from controlled effect=${primaryTerm.estimate.toFixed(4)}.`
            : `Effect indistinguishable from noise (p=${primaryTerm.pValue.toFixed(3)}).`,
      details: {
        estimate: primaryTerm.estimate,
        pValue: primaryTerm.pValue,
        rawCorrelation,
      },
    });
  }

  const interpretation = buildInterpretation({
    x: spec.x,
    y: spec.y,
    method: spec.method,
    verdict,
    primaryEstimate: primaryTerm.estimate,
    pValue: primaryTerm.pValue,
    elasticityAtMean,
    rawCorrelation,
    doseResponse,
  });

  return {
    label,
    method: spec.method,
    x: spec.x,
    y: spec.y,
    controls,
    lag,
    n: samples.length,
    rSquared,
    rawCorrelation,
    primaryEstimate: primaryTerm.estimate,
    stdError: primaryTerm.stdError,
    tStat: primaryTerm.tStat,
    pValue: primaryTerm.pValue,
    ci95: primaryTerm.ci95,
    elasticityAtMean,
    costPerUnitOutcome,
    terms,
    doseResponse,
    verdict,
    interpretation,
    flags,
  };
}
