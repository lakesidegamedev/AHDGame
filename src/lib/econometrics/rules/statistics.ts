/**
 * Zero-dependency econometric and statistical primitives for offline balance
 * audits and hypothesis testing. All functions are pure and synchronous.
 */

export interface RegressionTerm {
  name: string;
  estimate: number;
  stdError: number;
  tStat: number;
  pValue: number;
  ci95: [number, number];
}

export interface OlsResult {
  n: number;
  k: number;
  dof: number;
  rSquared: number;
  adjRSquared: number;
  residualStdError: number;
  singular: boolean;
  terms: RegressionTerm[];
}

export interface PanelObservation {
  entityId: string;
  turn: number;
  y: number;
  x: number[];
}

export interface FixedEffectsResult extends OlsResult {
  entityCount: number;
  timeCount: number;
  twoWay: boolean;
  withinRSquared: number;
}

export interface DidObservation {
  entityId: string;
  turn: number;
  treated: boolean;
  post: boolean;
  y: number;
}

export interface DidResult {
  n: number;
  att: number;
  stdError: number;
  tStat: number;
  pValue: number;
  ci95: [number, number];
  controlPre: number;
  controlPost: number;
  treatedPre: number;
  treatedPost: number;
  rSquared: number;
  preTrendSlopeDiff: number | null;
  preTrendPValue: number | null;
  preTrendWarning: boolean;
}

export function mean(xs: readonly number[]): number {
  if (xs.length === 0) return Number.NaN;
  let sum = 0;
  for (const x of xs) sum += x;
  return sum / xs.length;
}

function variance(xs: readonly number[], sample = true): number {
  const n = xs.length;
  if (n === 0 || (sample && n < 2)) return Number.NaN;
  const m = mean(xs);
  let sumSq = 0;
  for (const x of xs) {
    const d = x - m;
    sumSq += d * d;
  }
  return sumSq / (sample ? n - 1 : n);
}

export function stdDev(xs: readonly number[], sample = true): number {
  const v = variance(xs, sample);
  return Number.isFinite(v) && v >= 0 ? Math.sqrt(v) : Number.NaN;
}

export function quantile(xs: readonly number[], p: number): number {
  if (xs.length === 0) return Number.NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  const clamped = Math.max(0, Math.min(1, p));
  const idx = (sorted.length - 1) * clamped;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function median(xs: readonly number[]): number {
  return quantile(xs, 0.5);
}

export function pearsonCorrelation(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  const mx = mean(xs.slice(0, n));
  const my = mean(ys.slice(0, n));
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  const denom = Math.sqrt(vx * vy);
  if (!(denom > 0)) return null;
  return cov / denom;
}

function averageRanks(xs: readonly number[]): number[] {
  const indexed = xs.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(xs.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[indexed[k].i] = avgRank;
    i = j + 1;
  }
  return ranks;
}

export function spearmanCorrelation(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  return pearsonCorrelation(averageRanks(xs.slice(0, n)), averageRanks(ys.slice(0, n)));
}

/**
 * Standard normal CDF via Abramowitz & Stegun 26.2.17 (max error < 7.5e-8).
 */
function normalCdf(z: number): number {
  const abs = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * abs);
  const poly =
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const pdf = Math.exp(-0.5 * abs * abs) / Math.sqrt(2 * Math.PI);
  const upper = pdf * poly;
  return z >= 0 ? 1 - upper : upper;
}

/** Log-gamma via Lanczos approximation for Student-t tail evaluation. */
function logGamma(z: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i++) x += c[i] / (shifted + i);
  const t = shifted + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Continued-fraction regularized incomplete beta I_x(a, b). */
function betacf(a: number, b: number, x: number): number {
  const fpMin = 1e-30;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpMin) d = fpMin;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-10) break;
  }
  return h;
}

function regularizedBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/**
 * Exact two-sided Student-t p-value via the regularized incomplete beta,
 * falling back to normal approximation for very large dof.
 */
export function twoSidedPValue(tStat: number, dof: number): number {
  if (!Number.isFinite(tStat)) return 0;
  if (!(dof >= 1)) return 1;
  const absT = Math.abs(tStat);
  if (dof > 1000) {
    return Math.max(0, Math.min(1, 2 * (1 - normalCdf(absT))));
  }
  const x = dof / (dof + absT * absT);
  return Math.max(0, Math.min(1, regularizedBeta(x, dof / 2, 0.5)));
}

/** Critical t_{0.975, dof} by bisection on the exact two-sided p-value. */
function tCritical95(dof: number): number {
  if (!(dof >= 1)) return 1.96;
  if (dof > 1000) return 1.959964;
  let lo = 1.95;
  let hi = dof === 1 ? 13 : dof <= 2 ? 4.5 : 4.0;
  while (twoSidedPValue(hi, dof) > 0.05 && hi < 100) hi *= 2;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (twoSidedPValue(mid, dof) > 0.05) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

interface LinearSystemResult {
  solution: number[];
  inverse: number[][];
  singular: boolean;
}

function invertAugmented(
  A: readonly (readonly number[])[],
  ridge: number
): {
  inverse: number[][];
  singular: boolean;
} {
  const n = A.length;
  const aug: number[][] = Array.from({ length: n }, (_, i) => {
    const row = new Array<number>(2 * n).fill(0);
    for (let j = 0; j < n; j++) row[j] = A[i][j] + (i === j ? ridge : 0);
    row[n + i] = 1;
    return row;
  });

  let singular = false;
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(aug[col][col]);
    for (let r = col + 1; r < n; r++) {
      const abs = Math.abs(aug[r][col]);
      if (abs > maxAbs) {
        maxAbs = abs;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) {
      singular = true;
      break;
    }
    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }
    const pivot = aug[col][col];
    for (let j = col; j < 2 * n; j++) aug[col][j] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = aug[r][col];
      if (factor === 0) continue;
      for (let j = col; j < 2 * n; j++) aug[r][j] -= factor * aug[col][j];
    }
  }

  return {
    inverse: aug.map((row) => row.slice(n)),
    singular,
  };
}

/**
 * Solves A x = b via Gauss-Jordan elimination with partial pivoting and
 * computes A^{-1}. Falls back to a small diagonal ridge if near-singular.
 */
function solveLinearSystem(
  A: readonly (readonly number[])[],
  b: readonly number[]
): LinearSystemResult {
  const n = A.length;
  let result = invertAugmented(A, 0);
  const wasSingular = result.singular;
  if (result.singular) {
    result = invertAugmented(A, 1e-10);
  }
  const solution = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = 0; j < n; j++) sum += result.inverse[i][j] * b[j];
    solution[i] = sum;
  }
  return { solution, inverse: result.inverse, singular: wasSingular };
}

export function olsRegression(
  y: readonly number[],
  X: readonly (readonly number[])[],
  featureNames: readonly string[],
  includeIntercept = true
): OlsResult {
  const n = y.length;
  if (n === 0 || X.length !== n) {
    throw new Error(`Invalid OLS dimensions: y=${n}, X=${X.length}`);
  }
  const rawK = featureNames.length;
  const k = includeIntercept ? rawK + 1 : rawK;
  const names = includeIntercept ? ["(intercept)", ...featureNames] : [...featureNames];

  const design: number[][] = X.map((row) => (includeIntercept ? [1, ...row] : [...row]));
  const xtx: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const xty = new Array<number>(k).fill(0);

  for (let i = 0; i < n; i++) {
    const row = design[i];
    const yi = y[i];
    for (let a = 0; a < k; a++) {
      const ra = row[a];
      xty[a] += ra * yi;
      for (let b = a; b < k; b++) {
        xtx[a][b] += ra * row[b];
      }
    }
  }
  for (let a = 0; a < k; a++) {
    for (let b = 0; b < a; b++) xtx[a][b] = xtx[b][a];
  }

  const { solution: beta, inverse, singular } = solveLinearSystem(xtx, xty);
  const yMean = mean(y);
  let rss = 0;
  let tss = 0;
  for (let i = 0; i < n; i++) {
    let pred = 0;
    for (let a = 0; a < k; a++) pred += design[i][a] * beta[a];
    const err = y[i] - pred;
    rss += err * err;
    const dy = y[i] - yMean;
    tss += dy * dy;
  }

  const dof = Math.max(0, n - k);
  const sigma2 = dof > 0 ? rss / dof : 0;
  const residualStdError = Math.sqrt(Math.max(0, sigma2));
  const rSquared = tss > 0 ? 1 - rss / tss : rss === 0 ? 1 : 0;
  const adjRSquared = dof > 0 && n > 1 ? 1 - (1 - rSquared) * ((n - 1) / dof) : rSquared;
  const crit = tCritical95(Math.max(1, dof));

  const terms: RegressionTerm[] = names.map((name, idx) => {
    const diag = Math.max(0, inverse[idx][idx]);
    const se = dof > 0 ? Math.sqrt(sigma2 * diag) : Number.NaN;
    const est = beta[idx];
    const tStat =
      Number.isFinite(se) && se > 0 ? est / se : est === 0 ? 0 : Number.POSITIVE_INFINITY;
    const pValue = dof > 0 && Number.isFinite(se) ? twoSidedPValue(tStat, dof) : 1;
    const halfWidth = Number.isFinite(se) ? crit * se : 0;
    return {
      name,
      estimate: est,
      stdError: se,
      tStat,
      pValue,
      ci95: [est - halfWidth, est + halfWidth],
    };
  });

  return { n, k, dof, rSquared, adjRSquared, residualStdError, singular, terms };
}

export interface FixedEffectsSpec {
  featureNames: readonly string[];
  twoWay?: boolean;
}

/**
 * Within-transformation fixed effects estimator with entity (and optional
 * time) demeaning, adjusting degrees of freedom for absorbed effects.
 */
export function fixedEffectsRegression(
  rows: readonly PanelObservation[],
  spec: FixedEffectsSpec
): FixedEffectsResult {
  const twoWay = spec.twoWay === true;
  const k = spec.featureNames.length;
  const entityIds = [...new Set(rows.map((r) => r.entityId))];
  const turns = [...new Set(rows.map((r) => r.turn))];
  if (rows.length === 0) {
    throw new Error("fixedEffectsRegression requires at least one row");
  }

  const grandY = mean(rows.map((r) => r.y));
  const grandX = Array.from({ length: k }, (_, j) => mean(rows.map((r) => r.x[j])));

  const entitySumY = new Map<string, number>();
  const entitySumX = new Map<string, number[]>();
  const entityCount = new Map<string, number>();

  const timeSumY = new Map<number, number>();
  const timeSumX = new Map<number, number[]>();
  const timeCount = new Map<number, number>();

  for (const row of rows) {
    entitySumY.set(row.entityId, (entitySumY.get(row.entityId) ?? 0) + row.y);
    entityCount.set(row.entityId, (entityCount.get(row.entityId) ?? 0) + 1);
    const eVec = entitySumX.get(row.entityId) ?? new Array<number>(k).fill(0);
    for (let j = 0; j < k; j++) eVec[j] += row.x[j];
    entitySumX.set(row.entityId, eVec);

    if (twoWay) {
      timeSumY.set(row.turn, (timeSumY.get(row.turn) ?? 0) + row.y);
      timeCount.set(row.turn, (timeCount.get(row.turn) ?? 0) + 1);
      const tVec = timeSumX.get(row.turn) ?? new Array<number>(k).fill(0);
      for (let j = 0; j < k; j++) tVec[j] += row.x[j];
      timeSumX.set(row.turn, tVec);
    }
  }

  const demeanedY: number[] = [];
  const demeanedX: number[][] = [];
  for (const row of rows) {
    const ec = entityCount.get(row.entityId) ?? 1;
    const eMeanY = (entitySumY.get(row.entityId) ?? 0) / ec;
    const eVec = entitySumX.get(row.entityId) ?? new Array<number>(k).fill(0);
    if (twoWay) {
      const tc = timeCount.get(row.turn) ?? 1;
      const tMeanY = (timeSumY.get(row.turn) ?? 0) / tc;
      const tVec = timeSumX.get(row.turn) ?? new Array<number>(k).fill(0);
      demeanedY.push(row.y - eMeanY - tMeanY + grandY);
      demeanedX.push(
        Array.from({ length: k }, (_, j) => row.x[j] - eVec[j] / ec - tVec[j] / tc + grandX[j])
      );
    } else {
      demeanedY.push(row.y - eMeanY);
      demeanedX.push(Array.from({ length: k }, (_, j) => row.x[j] - eVec[j] / ec));
    }
  }

  const base = olsRegression(demeanedY, demeanedX, spec.featureNames, false);
  const absorbed = entityIds.length + (twoWay ? Math.max(0, turns.length - 1) : 0);
  const adjDof = Math.max(0, rows.length - k - absorbed);
  const scaleSe = base.dof > 0 && adjDof > 0 ? Math.sqrt(base.dof / adjDof) : Number.NaN;
  const crit = tCritical95(Math.max(1, adjDof));

  const terms: RegressionTerm[] = base.terms.map((t) => {
    const se = Number.isFinite(scaleSe) ? t.stdError * scaleSe : t.stdError;
    const tStat = Number.isFinite(se) && se > 0 ? t.estimate / se : t.tStat;
    const pValue = adjDof > 0 && Number.isFinite(se) ? twoSidedPValue(tStat, adjDof) : 1;
    const halfWidth = Number.isFinite(se) ? crit * se : 0;
    return {
      ...t,
      stdError: se,
      tStat,
      pValue,
      ci95: [t.estimate - halfWidth, t.estimate + halfWidth],
    };
  });

  const adjRSquared =
    adjDof > 0 && rows.length > 1
      ? 1 - (1 - base.rSquared) * ((rows.length - 1) / adjDof)
      : base.rSquared;

  return {
    ...base,
    dof: adjDof,
    adjRSquared,
    withinRSquared: base.rSquared,
    entityCount: entityIds.length,
    timeCount: turns.length,
    twoWay,
    terms,
  };
}

/**
 * Difference-in-Differences estimator: y ~ treated + post + (treated * post),
 * plus a linear pre-trend slope check when at least two pre-treatment turns exist.
 */
export function differenceInDifferences(obs: readonly DidObservation[]): DidResult {
  if (obs.length < 4) {
    throw new Error("differenceInDifferences requires at least 4 observations");
  }
  const cPre: number[] = [];
  const cPost: number[] = [];
  const tPre: number[] = [];
  const tPost: number[] = [];

  const y: number[] = [];
  const X: number[][] = [];
  for (const row of obs) {
    const tr = row.treated ? 1 : 0;
    const po = row.post ? 1 : 0;
    y.push(row.y);
    X.push([tr, po, tr * po]);
    if (!row.treated && !row.post) cPre.push(row.y);
    else if (!row.treated && row.post) cPost.push(row.y);
    else if (row.treated && !row.post) tPre.push(row.y);
    else tPost.push(row.y);
  }

  const fit = olsRegression(y, X, ["treated", "post", "did_att"], true);
  const attTerm = fit.terms[3];

  const preObs = obs.filter((o) => !o.post);
  const preTurns = new Set(preObs.map((o) => o.turn));
  let preTrendSlopeDiff: number | null = null;
  let preTrendPValue: number | null = null;
  let preTrendWarning = false;
  if (preTurns.size >= 2 && preObs.length >= 6) {
    const preY = preObs.map((o) => o.y);
    const preX = preObs.map((o) => [o.treated ? 1 : 0, o.turn, o.treated ? o.turn : 0]);
    const preFit = olsRegression(preY, preX, ["treated", "turn", "treated_x_turn"], true);
    const diffTerm = preFit.terms[3];
    preTrendSlopeDiff = diffTerm.estimate;
    preTrendPValue = diffTerm.pValue;
    preTrendWarning = diffTerm.pValue < 0.05 && Math.abs(diffTerm.estimate) > 1e-6;
  }

  return {
    n: obs.length,
    att: attTerm.estimate,
    stdError: attTerm.stdError,
    tStat: attTerm.tStat,
    pValue: attTerm.pValue,
    ci95: attTerm.ci95,
    controlPre: mean(cPre),
    controlPost: mean(cPost),
    treatedPre: mean(tPre),
    treatedPost: mean(tPost),
    rSquared: fit.rSquared,
    preTrendSlopeDiff,
    preTrendPValue,
    preTrendWarning,
  };
}

/** Midpoint arc elasticity ((y1-y0)/meanY) / ((x1-x0)/meanX). */
export function arcElasticity(x0: number, x1: number, y0: number, y1: number): number | null {
  const dx = x1 - x0;
  const meanX = (x0 + x1) / 2;
  const meanY = (y0 + y1) / 2;
  if (dx === 0 || meanX === 0 || meanY === 0) return null;
  const val = (y1 - y0) / meanY / (dx / meanX);
  return Number.isFinite(val) ? val : null;
}

/** Incremental cost per unit of outcome change. */
export function marginalCostPerUnit(
  cost0: number,
  cost1: number,
  out0: number,
  out1: number
): number | null {
  const dOut = out1 - out0;
  if (dOut === 0 || !Number.isFinite(dOut)) return null;
  const val = (cost1 - cost0) / dOut;
  return Number.isFinite(val) ? val : null;
}

/** Saturation ratio f / (f + halfSat) in [0, 1). */
export function saturationRatio(spend: number, halfSat: number): number {
  if (!(spend > 0) || !(halfSat > 0)) return 0;
  return spend / (spend + halfSat);
}
