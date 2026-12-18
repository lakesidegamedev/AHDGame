/**
 * Bounded production planning, before any order moves cash. The physical
 * constraints have a feasible zero opening and each activity is bounded 0..1.
 * A bounded-variable simplex keeps one row per commodity, rather than adding
 * one dense row per plant just to enforce its nameplate ceiling.
 */
import {
  runRustFeasibleProduction,
  runRustFeasibleProductionSparse,
  rustProducerMarketMode,
} from "./rustBridge";

/**
 * Market setup visits activities in column order. Multiple inputs and outputs
 * for the same resource can only change the most recent coefficient.
 */
export class ActivityCoefficients {
  private readonly columns: number[] = [];
  private readonly amounts: number[] = [];

  add(column: number, delta: number) {
    if (delta === 0) return;
    const last = this.columns.length - 1;
    if (last < 0 || column > this.columns[last]) {
      this.columns.push(column);
      this.amounts.push(delta);
      return;
    }
    if (column !== this.columns[last]) throw new Error("Unordered production activity");
    const next = this.amounts[last] + delta;
    if (next === 0) {
      this.columns.pop();
      this.amounts.pop();
    } else this.amounts[last] = next;
  }

  forEach(visit: (amount: number, column: number) => void) {
    for (let i = 0; i < this.columns.length; i++) visit(this.amounts[i], this.columns[i]);
  }

  *[Symbol.iterator](): IterableIterator<[number, number]> {
    for (let i = 0; i < this.columns.length; i++) yield [this.columns[i], this.amounts[i]];
  }

  values() {
    return this.amounts.values();
  }

  /** @internal */
  countInto(counts: Uint32Array, n: number) {
    const cols = this.columns;
    const amts = this.amounts;
    for (let k = 0; k < cols.length; k++) {
      const j = cols[k];
      const v = amts[k];
      if (!Number.isInteger(j) || j < 0 || j >= n || !Number.isFinite(v))
        throw new Error("Invalid production resource constraint");
      if (v !== 0) counts[j]++;
    }
  }

  /** @internal */
  fillSparse(row: number, next: Uint32Array, rowIdx: Uint32Array, vals: Float64Array) {
    const cols = this.columns;
    const amts = this.amounts;
    for (let k = 0; k < cols.length; k++) {
      const v = amts[k];
      if (v !== 0) {
        const pos = next[cols[k]]++;
        rowIdx[pos] = row;
        vals[pos] = v;
      }
    }
  }

  /** @internal */
  rawColumns(): readonly number[] {
    return this.columns;
  }

  /** @internal */
  rawAmounts(): readonly number[] {
    return this.amounts;
  }
}

export interface SparseProductionConstraint {
  available: number;
  /** Column index -> non-zero coefficient. */
  entries: ReadonlyMap<number, number> | ActivityCoefficients;
}

/**
 * Sparse-constraint front end to `feasibleProduction`. Avoids allocating
 * dense m x n coefficient arrays before identical-column reduction and runs
 * final residual reconciliation directly over non-zero entries.
 */
export function feasibleProductionSparse(input: {
  activities: readonly { id: string; value: number }[];
  constraints: readonly SparseProductionConstraint[];
  maximumPivots?: number;
}): number[] {
  const n = input.activities.length;
  const m = input.constraints.length;
  const ids = new Set<string>();
  for (let j = 0; j < n; j++) {
    const a = input.activities[j];
    if (!a.id || ids.has(a.id) || !Number.isFinite(a.value) || a.value < 0)
      throw new Error("Invalid production activity");
    ids.add(a.id);
  }
  if (n === 0) return [];
  if (m === 0) return Array<number>(n).fill(1);
  if (rustProducerMarketMode() === "on") {
    const counts = new Uint32Array(n);
    const available = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const constraint = input.constraints[i];
      if (!Number.isFinite(constraint.available) || constraint.available < 0)
        throw new Error("Invalid production resource constraint");
      available[i] = constraint.available;
      if (constraint.entries instanceof ActivityCoefficients) {
        constraint.entries.countInto(counts, n);
      } else {
        constraint.entries.forEach((value, j) => {
          if (!Number.isInteger(j) || j < 0 || j >= n || !Number.isFinite(value))
            throw new Error("Invalid production resource constraint");
          if (value !== 0) counts[j]++;
        });
      }
    }
    const colPtr = new Uint32Array(n + 1);
    for (let j = 0; j < n; j++) colPtr[j + 1] = colPtr[j] + counts[j];
    const rowIdx = new Uint32Array(colPtr[n]);
    const vals = new Float64Array(colPtr[n]);
    const next = colPtr.slice(0, n);
    for (let i = 0; i < m; i++) {
      const entries = input.constraints[i].entries;
      if (entries instanceof ActivityCoefficients) {
        entries.fillSparse(i, next, rowIdx, vals);
      } else {
        entries.forEach((value, j) => {
          if (value !== 0) {
            const k = next[j]++;
            rowIdx[k] = i;
            vals[k] = value;
          }
        });
      }
    }
    const values = new Float64Array(n);
    for (let j = 0; j < n; j++) values[j] = input.activities[j].value;
    const rust = runRustFeasibleProductionSparse({
      colPtr,
      rowIdx,
      vals,
      available,
      values,
      maximumPivots: input.maximumPivots,
    });
    if (rust) {
      if (rust.nonConverged) productionRepairStats.nonConverged++;
      return rust.values;
    }
  }
  // Group identical columns in O(nnz) using sparse entries.
  const colNonZeros: string[][] = Array.from({ length: n }, (_, j) => [
    String(input.activities[j].value),
  ]);
  for (let i = 0; i < m; i++) {
    const c = input.constraints[i];
    if (!Number.isFinite(c.available) || c.available < 0)
      throw new Error("Invalid production resource constraint");
    if (c.entries instanceof ActivityCoefficients) {
      const cols = c.entries.rawColumns();
      const amts = c.entries.rawAmounts();
      for (let k = 0; k < cols.length; k++) {
        const v = amts[k];
        if (!Number.isFinite(v)) throw new Error("Invalid production resource constraint");
        if (v !== 0) colNonZeros[cols[k]].push(`${i}:${v}`);
      }
    } else {
      for (const [j, v] of c.entries) {
        if (!Number.isFinite(v)) throw new Error("Invalid production resource constraint");
        if (v !== 0) colNonZeros[j].push(`${i}:${v}`);
      }
    }
  }
  const groups = new Map<string, number[]>();
  for (let j = 0; j < n; j++) {
    const key = colNonZeros[j].join("|");
    let members = groups.get(key);
    if (!members) {
      members = [];
      groups.set(key, members);
    }
    members.push(j);
  }
  const memberLists = [...groups.values()];
  const gCount = memberLists.length;
  const groupOfCol = new Int32Array(n);
  for (let gi = 0; gi < gCount; gi++) {
    const list = memberLists[gi];
    for (let k = 0; k < list.length; k++) groupOfCol[list[k]] = gi;
  }
  const groupedActivities = memberLists.map((indices) => ({
    id: input.activities[indices[0]].id,
    value: input.activities[indices[0]].value * indices.length,
  }));
  const groupedConstraints = input.constraints.map((c) => {
    const coefficients = new Array<number>(gCount).fill(0);
    if (c.entries instanceof ActivityCoefficients) {
      const cols = c.entries.rawColumns();
      const amts = c.entries.rawAmounts();
      for (let k = 0; k < cols.length; k++) {
        const v = amts[k];
        if (v !== 0) coefficients[groupOfCol[cols[k]]] += v;
      }
    } else {
      for (const [j, v] of c.entries) {
        if (v !== 0) coefficients[groupOfCol[j]] += v;
      }
    }
    return { available: c.available, coefficients };
  });
  const fractions = feasibleProduction({
    activities: groupedActivities,
    constraints: groupedConstraints,
    maximumPivots: input.maximumPivots,
    alreadyGrouped: true,
  });
  const result = new Array<number>(n);
  for (let gi = 0; gi < gCount; gi++) {
    const frac = fractions[gi];
    const list = memberLists[gi];
    for (let k = 0; k < list.length; k++) result[list[k]] = frac;
  }
  return reconcileProductionSparse(result, input.constraints);
}

function reconcileProductionSparse(
  result: number[],
  constraints: readonly SparseProductionConstraint[]
): number[] {
  for (let j = 0; j < result.length; j++) {
    if (!Number.isFinite(result[j]) || result[j] < -1e-7 || result[j] > 1 + 1e-7)
      throw new Error("Invalid feasible production bound");
    result[j] = Math.max(0, Math.min(1, result[j]));
  }
  const usedOf = (c: SparseProductionConstraint) => {
    let sum = 0;
    if (c.entries instanceof ActivityCoefficients) {
      const cols = c.entries.rawColumns();
      const amts = c.entries.rawAmounts();
      for (let k = 0; k < cols.length; k++) sum += amts[k] * result[cols[k]];
    } else {
      for (const [j, v] of c.entries) sum += v * result[j];
    }
    return sum;
  };
  const scaleOf = (c: SparseProductionConstraint) => {
    let absSum = 0;
    if (c.entries instanceof ActivityCoefficients) {
      const amts = c.entries.rawAmounts();
      for (let k = 0; k < amts.length; k++) absSum += Math.abs(amts[k]);
    } else {
      for (const v of c.entries.values()) absSum += Math.abs(v);
    }
    return Math.max(1, c.available, absSum);
  };
  const overBy = (c: SparseProductionConstraint) => (usedOf(c) - c.available) / scaleOf(c);
  let worst = 0;
  for (const c of constraints) worst = Math.max(worst, overBy(c));
  if (worst <= NOISE_RESIDUAL) return result;
  productionRepairStats.repairs++;
  productionRepairStats.worstRelative = Math.max(productionRepairStats.worstRelative, worst);
  for (let pass = 0; pass < 8; pass++) {
    let repaired = false;
    for (const c of constraints) {
      if (overBy(c) <= NOISE_RESIDUAL) continue;
      let consumed = 0;
      let supplied = 0;
      if (c.entries instanceof ActivityCoefficients) {
        const cols = c.entries.rawColumns();
        const amts = c.entries.rawAmounts();
        for (let k = 0; k < cols.length; k++) {
          const value = amts[k];
          if (value > 0) consumed += value * result[cols[k]];
          else supplied += value * result[cols[k]];
        }
        const factor = Math.max(0, Math.min(1, (c.available - supplied) / consumed));
        for (let k = 0; k < cols.length; k++) {
          if (amts[k] > 0) result[cols[k]] *= factor;
        }
      } else {
        for (const [j, value] of c.entries) {
          if (value > 0) consumed += value * result[j];
          else supplied += value * result[j];
        }
        const factor = Math.max(0, Math.min(1, (c.available - supplied) / consumed));
        for (const [j, value] of c.entries) {
          if (value > 0) result[j] *= factor;
        }
      }
      repaired = true;
    }
    if (!repaired) break;
  }
  let scale = 1;
  for (const c of constraints) {
    const used = usedOf(c);
    if (used > c.available + scaleOf(c) * NOISE_RESIDUAL)
      scale = Math.min(scale, c.available / used);
  }
  if (scale < 1) {
    productionRepairStats.uniformScales++;
    for (let j = 0; j < result.length; j++) result[j] *= scale * (1 - 1e-12);
  }
  return result;
}

export function feasibleProduction(input: {
  activities: readonly { id: string; value: number }[];
  constraints: readonly { available: number; coefficients: readonly number[] }[];
  maximumPivots?: number;
  alreadyGrouped?: boolean;
}): number[] {
  const n = input.activities.length;
  const m = input.constraints.length;
  const width = n + m;
  const ids = new Set<string>();
  for (const a of input.activities) {
    if (!a.id || ids.has(a.id) || !Number.isFinite(a.value) || a.value < 0)
      throw new Error("Invalid production activity");
    ids.add(a.id);
  }
  if (rustProducerMarketMode() === "on" && n > 0 && m > 0) {
    const colPtr = new Uint32Array(n + 1);
    const rowIndices: number[] = [];
    const entries: number[] = [];
    const available = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const constraint = input.constraints[i];
      if (
        !Number.isFinite(constraint.available) ||
        constraint.available < 0 ||
        constraint.coefficients.length !== n
      )
        throw new Error("Invalid production resource constraint");
      available[i] = constraint.available;
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < m; i++) {
        const value = input.constraints[i].coefficients[j];
        if (!Number.isFinite(value)) throw new Error("Invalid production resource constraint");
        if (value !== 0) {
          rowIndices.push(i);
          entries.push(value);
        }
      }
      colPtr[j + 1] = rowIndices.length;
    }
    const values = new Float64Array(n);
    for (let j = 0; j < n; j++) values[j] = input.activities[j].value;
    const rustResult =
      runRustFeasibleProductionSparse({
        colPtr,
        rowIdx: Uint32Array.from(rowIndices),
        vals: Float64Array.from(entries),
        available,
        values,
        maximumPivots: input.maximumPivots,
      }) ?? (m * n <= 200_000 ? runRustFeasibleProduction(input) : null);
    if (rustResult) {
      if (rustResult.nonConverged) productionRepairStats.nonConverged++;
      return rustResult.values;
    }
  }
  const rows = input.constraints.map((constraint, i) => {
    const coeffs = constraint.coefficients;
    if (!Number.isFinite(constraint.available) || constraint.available < 0 || coeffs.length !== n)
      throw new Error("Invalid production resource constraint");
    let scale = 1e-12;
    for (let j = 0; j < n; j++) {
      const v = coeffs[j];
      if (!Number.isFinite(v)) throw new Error("Invalid production resource constraint");
      const av = v < 0 ? -v : v;
      if (av > scale) scale = av;
    }
    const row = new Float64Array(width);
    for (let j = 0; j < n; j++) {
      const v = coeffs[j];
      if (v !== 0) row[j] = v / scale;
    }
    row[n + i] = 1;
    return { row, value: constraint.available / scale };
  });
  // Identical columns affect the objective and every resource only through
  // their total activity. Solve their aggregate once, then give each member
  // the same fraction. This is an exact reduction, without rounded grouping.
  // Encode only non-zero entries per column to avoid allocating and
  // stringifying dense zero vectors across hundreds of constraints.
  if (!input.alreadyGrouped) {
    const groups = new Map<string, number[]>();
    const colNonZeros: string[][] = Array.from({ length: n }, (_, j) => [
      String(input.activities[j].value),
    ]);
    for (let i = 0; i < m; i++) {
      const coeffs = input.constraints[i].coefficients;
      for (let j = 0; j < n; j++) {
        const v = coeffs[j];
        if (v !== 0) colNonZeros[j].push(`${i}:${v}`);
      }
    }
    for (let j = 0; j < n; j++) {
      const key = colNonZeros[j].join("|");
      const members = groups.get(key);
      if (members) members.push(j);
      else groups.set(key, [j]);
    }
    if (groups.size < n) {
      const members = [...groups.values()];
      const fractions = feasibleProduction({
        activities: members.map((indices) => ({
          id: input.activities[indices[0]].id,
          value: input.activities[indices[0]].value * indices.length,
        })),
        constraints: input.constraints.map((constraint) => ({
          available: constraint.available,
          coefficients: members.map(
            (indices) => constraint.coefficients[indices[0]] * indices.length
          ),
        })),
        maximumPivots: input.maximumPivots,
      });
      const result = Array<number>(n);
      members.forEach((indices, i) =>
        indices.forEach((j) => {
          result[j] = fractions[i];
        })
      );
      return reconcileProduction(result, input.constraints);
    }
  }
  const coefficients = rows.map((r) => r.row);
  const values = rows.map((r) => r.value);
  const basic = rows.map((_, i) => n + i);
  const isBasic = new Uint8Array(width);
  for (const j of basic) isBasic[j] = 1;
  const nonbasic = new Float64Array(width);
  const reduced = new Float64Array(width);
  let objectiveScale = 1;
  for (let j = 0; j < n; j++) {
    const v = input.activities[j].value;
    if (v > objectiveScale) objectiveScale = v;
  }
  for (let j = 0; j < n; j++) reduced[j] = input.activities[j].value / objectiveScale;
  const tolerance = 1e-10;
  const limit = input.maximumPivots ?? Math.max(1024, 10 * (n + m));
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid production pivot limit");
  const upper = (j: number) => (j < n ? 1 : Infinity);
  const nzCols = new Int32Array(width);
  // Anti-cycling: a long run of degenerate pivots (steps of zero length) can
  // cycle forever under the largest-improvement rule. After a streak of them,
  // switch to Bland's rule (lowest-index improving column, lowest-index
  // leaving row), which cannot cycle, until a pivot makes real progress.
  let degenerateStreak = 0;
  for (let pivot = 0; pivot < limit; pivot++) {
    const bland = degenerateStreak >= DEGENERATE_PIVOTS_BEFORE_BLAND;
    // Prefer a strong improving column; use stable activity order for ties.
    let entering = -1;
    let direction = 1;
    let improvement = tolerance;
    for (let j = 0; j < width; j++) {
      if (isBasic[j]) continue;
      const d = nonbasic[j] === 0 ? 1 : -1;
      const imp = reduced[j] * d;
      if (imp > improvement) {
        entering = j;
        direction = d;
        improvement = imp;
        if (bland) break;
      }
    }
    if (entering < 0) {
      const result = Array.from(nonbasic.slice(0, n));
      for (let i = 0; i < m; i++) if (basic[i] < n) result[basic[i]] = values[i];
      return reconcileProduction(result, input.constraints);
    }
    // A ratio tie must be exact: choosing a larger step, even within an
    // absolute epsilon, can overdraw a scarce input after row rescaling.
    let step = upper(entering);
    let leaving = -1;
    for (let i = 0; i < m; i++) {
      const movement = coefficients[i][entering] * direction;
      const available =
        movement > tolerance
          ? values[i] / movement
          : movement < -tolerance
            ? (upper(basic[i]) - values[i]) / -movement
            : Infinity;
      if (available < step || (available === step && (leaving < 0 || basic[i] < basic[leaving]))) {
        step = Math.max(0, available);
        leaving = i;
      }
    }
    if (!Number.isFinite(step)) throw new Error("Unbounded production activity");
    degenerateStreak = step > 1e-12 ? 0 : degenerateStreak + 1;
    const enteringValue = nonbasic[entering] + direction * step;
    const delta = direction * step;
    for (let i = 0; i < m; i++) {
      const c = coefficients[i][entering];
      if (c !== 0) values[i] -= c * delta;
    }
    if (leaving < 0) {
      nonbasic[entering] = enteringValue;
      continue;
    }
    const oldBasic = basic[leaving];
    nonbasic[oldBasic] = values[leaving] < 0.5 * upper(oldBasic) ? 0 : upper(oldBasic);
    // Slack variables have no finite upper bound, so a leaving slack is zero.
    if (oldBasic >= n) nonbasic[oldBasic] = 0;
    const pivotRow = coefficients[leaving];
    const pivotValue = pivotRow[entering];
    let nzLen = 0;
    for (let j = 0; j < width; j++) {
      const v = pivotRow[j];
      if (v !== 0) {
        pivotRow[j] = v / pivotValue;
        nzCols[nzLen++] = j;
      }
    }
    for (let i = 0; i < m; i++) {
      if (i === leaving) continue;
      const rowI = coefficients[i];
      const factor = rowI[entering];
      if (factor > -1e-15 && factor < 1e-15) continue;
      for (let k = 0; k < nzLen; k++) {
        const j = nzCols[k];
        rowI[j] -= factor * pivotRow[j];
      }
    }
    const cost = reduced[entering];
    if (cost !== 0) {
      for (let k = 0; k < nzLen; k++) {
        const j = nzCols[k];
        reduced[j] -= cost * pivotRow[j];
      }
    }
    values[leaving] = enteringValue;
    nonbasic[entering] = 0;
    isBasic[oldBasic] = 0;
    isBasic[entering] = 1;
    basic[leaving] = entering;
  }
  // The pivot limit ran out (a degenerate cycle). Every simplex iterate is
  // feasible, so the current one is a valid, if not optimal, plan: use it
  // rather than halting the turn, and count it.
  productionRepairStats.nonConverged++;
  const fallback = Array.from(nonbasic.slice(0, n));
  for (let i = 0; i < m; i++) if (basic[i] < n) fallback[basic[i]] = values[i];
  return reconcileProduction(fallback, input.constraints);
}

/**
 * The simplex solve eliminates dense, rescaled rows in floating point with no
 * refactorisation, so on an ill-conditioned row a binding constraint can come
 * back over its limit; the error grows with row size and coefficient spread
 * (randomised large rows overshoot by far more than the few millionths seen in
 * play). The result is never rejected: overdrawn rows first trim their net
 * consumers, then, if any row is still over, every activity is scaled by one
 * common factor. That always works: all limits are non-negative, so scaling
 * toward the zero opening can only lower a row's net use. Repairs beyond
 * rounding noise are counted.
 */
/** Consecutive zero-length pivots after which the solve switches to Bland's rule. */
const DEGENERATE_PIVOTS_BEFORE_BLAND = 48;

export const productionRepairStats = {
  repairs: 0,
  uniformScales: 0,
  worstRelative: 0,
  /** Solves that hit the pivot limit and returned their last feasible iterate. */
  nonConverged: 0,
};
const NOISE_RESIDUAL = 1e-9;

export function reconcileProduction(
  result: number[],
  constraints: readonly { available: number; coefficients: readonly number[] }[]
): number[] {
  for (let j = 0; j < result.length; j++) {
    if (!Number.isFinite(result[j]) || result[j] < -1e-7 || result[j] > 1 + 1e-7)
      throw new Error("Invalid feasible production bound");
    result[j] = Math.max(0, Math.min(1, result[j]));
  }
  const usedOf = (constraint: { coefficients: readonly number[] }) =>
    constraint.coefficients.reduce((sum, value, j) => sum + value * result[j], 0);
  const scaleOf = (constraint: { available: number; coefficients: readonly number[] }) =>
    Math.max(
      1,
      constraint.available,
      constraint.coefficients.reduce((sum, v) => sum + Math.abs(v), 0)
    );
  const overBy = (constraint: { available: number; coefficients: readonly number[] }) =>
    (usedOf(constraint) - constraint.available) / scaleOf(constraint);
  let worst = 0;
  for (const constraint of constraints) worst = Math.max(worst, overBy(constraint));
  if (worst <= NOISE_RESIDUAL) return result;
  productionRepairStats.repairs++;
  productionRepairStats.worstRelative = Math.max(productionRepairStats.worstRelative, worst);
  // Trimming consumers of one resource can raise another that those activities
  // supply, so repeat until every row settles.
  for (let pass = 0; pass < 8; pass++) {
    let repaired = false;
    for (const constraint of constraints) {
      if (overBy(constraint) <= NOISE_RESIDUAL) continue;
      let consumed = 0;
      let supplied = 0;
      constraint.coefficients.forEach((value, j) => {
        if (value > 0) consumed += value * result[j];
        else supplied += value * result[j];
      });
      const factor = Math.max(0, Math.min(1, (constraint.available - supplied) / consumed));
      constraint.coefficients.forEach((value, j) => {
        if (value > 0) result[j] *= factor;
      });
      repaired = true;
    }
    if (!repaired) break;
  }
  let scale = 1;
  for (const constraint of constraints) {
    const used = usedOf(constraint);
    if (used > constraint.available + scaleOf(constraint) * NOISE_RESIDUAL)
      scale = Math.min(scale, constraint.available / used);
  }
  if (scale < 1) {
    productionRepairStats.uniformScales++;
    for (let j = 0; j < result.length; j++) result[j] *= scale * (1 - 1e-12);
  }
  return result;
}
