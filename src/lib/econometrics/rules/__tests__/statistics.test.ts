import { describe, expect, it } from "vitest";
import {
  arcElasticity,
  differenceInDifferences,
  fixedEffectsRegression,
  marginalCostPerUnit,
  mean,
  median,
  olsRegression,
  pearsonCorrelation,
  quantile,
  saturationRatio,
  spearmanCorrelation,
  stdDev,
  twoSidedPValue,
} from "../statistics";

describe("statistics primitives", () => {
  it("computes descriptive stats and correlations accurately", () => {
    const xs = [1, 2, 3, 4, 5];
    const ys = [2, 4, 6, 8, 10];
    expect(mean(xs)).toBeCloseTo(3, 8);
    expect(stdDev(xs)).toBeCloseTo(Math.sqrt(2.5), 8);
    expect(median(xs)).toBe(3);
    expect(quantile(xs, 0.25)).toBeCloseTo(2, 8);
    expect(quantile(xs, 0.75)).toBeCloseTo(4, 8);
    expect(pearsonCorrelation(xs, ys)).toBeCloseTo(1, 8);
    expect(spearmanCorrelation(xs, [10, 20, 40, 80, 100])).toBeCloseTo(1, 8);
    expect(pearsonCorrelation([1, 1, 1], [1, 2, 3])).toBeNull();
  });

  it("computes exact Student-t two-sided p-values", () => {
    expect(twoSidedPValue(0, 10)).toBeCloseTo(1, 5);
    expect(twoSidedPValue(2.228, 10)).toBeCloseTo(0.05, 3);
    expect(twoSidedPValue(1.96, 5000)).toBeCloseTo(0.05, 3);
    expect(twoSidedPValue(5, 30)).toBeLessThan(0.001);
  });

  it("recovers exact OLS parameters on linear data", () => {
    const X: number[][] = [];
    const y: number[] = [];
    for (let i = 0; i < 20; i++) {
      const x1 = i * 0.5;
      const x2 = (i % 4) - 1.5;
      X.push([x1, x2]);
      y.push(3.5 + 2.0 * x1 - 1.2 * x2);
    }
    const fit = olsRegression(y, X, ["x1", "x2"]);
    expect(fit.rSquared).toBeCloseTo(1, 8);
    expect(fit.terms[0].estimate).toBeCloseTo(3.5, 6);
    expect(fit.terms[1].estimate).toBeCloseTo(2.0, 6);
    expect(fit.terms[2].estimate).toBeCloseTo(-1.2, 6);
  });

  it("resolves omitted-variable confounding (Simpson's paradox) with controls", () => {
    // True causal effect: y = 10 - 1.0 * x + 5.0 * confounder.
    // Confounder rises with x, so naive OLS makes x look positively correlated with y.
    const y: number[] = [];
    const xOnly: number[][] = [];
    const xWithControl: number[][] = [];
    for (let i = 0; i < 40; i++) {
      const x = i % 10;
      const z = x * 0.6 + (i % 4) * 0.5;
      const noise = ((i * 7) % 5) * 0.05 - 0.1;
      y.push(10 - 1.0 * x + 5.0 * z + noise);
      xOnly.push([x]);
      xWithControl.push([x, z]);
    }
    const naive = olsRegression(y, xOnly, ["x"]);
    const controlled = olsRegression(y, xWithControl, ["x", "z"]);
    expect(naive.terms[1].estimate).toBeGreaterThan(0);
    expect(controlled.terms[1].estimate).toBeCloseTo(-1.0, 1);
    expect(controlled.terms[2].estimate).toBeCloseTo(5.0, 1);
  });

  it("recovers within-entity causal slope using panel fixed effects", () => {
    const rows = [];
    const entities = [
      { id: "A", alpha: 50, baseX: 10 },
      { id: "B", alpha: 20, baseX: 2 },
      { id: "C", alpha: 35, baseX: 6 },
      { id: "D", alpha: 5, baseX: 0 },
    ];
    for (const e of entities) {
      for (let t = 0; t < 10; t++) {
        const x = e.baseX + (t % 5) * 0.4;
        const noise = ((t * 3 + e.baseX) % 7) * 0.01 - 0.03;
        // True effect is -2.0 * x, masked in pooled OLS by entity alpha.
        rows.push({ entityId: e.id, turn: t, y: e.alpha - 2.0 * x + noise, x: [x] });
      }
    }
    const pooled = olsRegression(
      rows.map((r) => r.y),
      rows.map((r) => r.x),
      ["x"]
    );
    const fe = fixedEffectsRegression(rows, { featureNames: ["x"] });
    expect(pooled.terms[1].estimate).toBeGreaterThan(0);
    expect(fe.terms[0].estimate).toBeCloseTo(-2.0, 2);
    expect(fe.entityCount).toBe(4);
  });

  it("recovers exact ATT and detects non-parallel pre-trends in DiD", () => {
    const obs = [];
    for (let i = 0; i < 6; i++) {
      const treated = i % 2 === 1;
      for (let t = 0; t < 6; t++) {
        const post = t >= 3;
        const y = 10 + (treated ? 4 : 0) + t * 0.5 + (treated && post ? -3.5 : 0);
        obs.push({ entityId: `e${i}`, turn: t, treated, post, y });
      }
    }
    const parallel = differenceInDifferences(obs);
    expect(parallel.att).toBeCloseTo(-3.5, 4);
    expect(parallel.preTrendWarning).toBe(false);

    const skewedObs = obs.map((o) => ({
      ...o,
      y: o.y + (o.treated ? o.turn * 1.2 : 0),
    }));
    const nonParallel = differenceInDifferences(skewedObs);
    expect(nonParallel.preTrendWarning).toBe(true);
  });

  it("handles elasticity, marginal cost, and saturation edge cases", () => {
    expect(arcElasticity(10, 20, 100, 150)).toBeCloseTo(0.6, 8);
    expect(arcElasticity(10, 10, 100, 150)).toBeNull();
    expect(marginalCostPerUnit(100, 200, 10, 15)).toBeCloseTo(20, 8);
    expect(marginalCostPerUnit(100, 200, 10, 10)).toBeNull();
    expect(saturationRatio(4000, 4000)).toBeCloseTo(0.5, 8);
    expect(saturationRatio(0, 4000)).toBe(0);
    expect(saturationRatio(-5, 4000)).toBe(0);
  });
});
