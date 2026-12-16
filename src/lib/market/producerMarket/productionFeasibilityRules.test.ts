import { describe, expect, it } from "vitest";
import {
  ActivityCoefficients,
  feasibleProduction,
  feasibleProductionSparse,
  productionRepairStats,
  reconcileProduction,
} from "./productionFeasibilityRules";

describe("joint physical production feasibility", () => {
  it("nets repeated contributions from a plant before solving in column order", () => {
    const row = new ActivityCoefficients();
    row.add(0, -2);
    row.add(0, 1);
    row.add(1, 4);
    row.add(1, -4);
    row.add(2, 0);
    row.add(3, 5);
    row.add(3, -5);
    row.add(3, 2);
    expect([...row]).toEqual([
      [0, -1],
      [3, 2],
    ]);
    expect([...row.values()]).toEqual([-1, 2]);
    const solve = (entries: ActivityCoefficients | Map<number, number>) =>
      feasibleProductionSparse({
        activities: ["supply", "balanced", "unused", "demand"].map((id) => ({ id, value: 1 })),
        constraints: [{ available: 0, entries }],
      });
    const direct = solve(row);
    expect(direct).toEqual(solve(new Map(row)));
    expect(direct[3]).toBeCloseTo(0.5, 12);
    expect(() => row.add(1, 1)).toThrow("Unordered production activity");
  });

  it("matches dense feasibility after sparse column grouping", () => {
    const activities = Array.from({ length: 60 }, (_, i) => ({
      id: `site:${i}`,
      value: i < 30 ? 4 : 2,
    }));
    const constraints = [
      { available: 20, coefficients: activities.map((_, i) => (i < 30 ? 1 : 2)) },
      { available: 15, coefficients: activities.map((_, i) => (i < 30 ? 2 : 1)) },
    ];
    const sparse = feasibleProductionSparse({
      activities,
      constraints: constraints.map((row) => ({
        available: row.available,
        entries: new Map(row.coefficients.map((value, index) => [index, value])),
      })),
    });
    const dense = feasibleProduction({ activities, constraints });
    sparse.forEach((value, index) => expect(value).toBeCloseTo(dense[index], 12));
  });

  it("keeps upstream suppliers running while limiting a competing final producer", () => {
    const result = feasibleProduction({
      activities: [
        { id: "power", value: 100 },
        { id: "steel", value: 100 },
        { id: "final", value: 100 },
      ],
      constraints: [
        { available: 0, coefficients: [-100, 50, 100] },
        { available: 0, coefficients: [50, -100, 100] },
      ],
    });
    expect(result[0]).toBeCloseTo(1);
    expect(result[1]).toBeCloseTo(1);
    expect(result[2]).toBeCloseTo(0.5);
  });

  it("respects opening resources, activity bounds and a shared cash constraint", () => {
    const result = feasibleProduction({
      activities: [
        { id: "a", value: 3 },
        { id: "b", value: 2 },
      ],
      constraints: [{ available: 1.5, coefficients: [1, 1] }],
    });
    expect(result[0]).toBeCloseTo(1);
    expect(result[1]).toBeCloseTo(0.5);
    expect(
      feasibleProduction({
        activities: [{ id: "a", value: 1 }],
        constraints: [{ available: 0, coefficients: [1] }],
      })
    ).toEqual([0]);
    expect(feasibleProduction({ activities: [{ id: "a", value: 1 }], constraints: [] })).toEqual([
      1,
    ]);
  });

  it("uses the stricter input limit even when the ratios differ by less than the pivot epsilon", () => {
    const activity = [{ id: "plant", value: 1 }];
    // Resource order must not let a nearly empty first input override an empty
    // second input. Both are physical limits, independent of objective precision.
    for (const available of [
      [5e-11, 0],
      [0, 5e-11],
    ]) {
      expect(
        feasibleProduction({
          activities: activity,
          constraints: available.map((amount) => ({ available: amount, coefficients: [1] })),
        })
      ).toEqual([0]);
    }
    expect(
      feasibleProduction({
        activities: activity,
        constraints: [
          { available: 5e-11, coefficients: [1] },
          { available: 1e-11, coefficients: [1] },
        ],
      })
    ).toEqual([1e-11]);
  });

  it("cannot manufacture a net resource from an unproductive closed cycle", () => {
    expect(
      feasibleProduction({
        activities: [
          { id: "a", value: 1 },
          { id: "b", value: 1 },
        ],
        constraints: [
          { available: 0, coefficients: [-1, 2] },
          { available: 0, coefficients: [2, -1] },
        ],
      })
    ).toEqual([0, 0]);
  });

  it("shares an exact aggregate solution across identical plants", () => {
    const result = feasibleProduction({
      activities: Array.from({ length: 200 }, (_, i) => ({ id: `plant:${i}`, value: 2 })),
      constraints: [{ available: 50, coefficients: Array(200).fill(1) }],
    });
    expect(result).toEqual(Array(200).fill(0.25));
    expect(result.reduce((sum, fraction) => sum + fraction * 2, 0)).toBe(100);
  });

  it("matches an independent vertex enumeration for bounded two-activity resource markets", () => {
    let seed = 4322;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let example = 0; example < 200; example++) {
      const repetitions = example % 2 === 0 ? [1, 1] : [2, 3];
      const value = [(1 + (next() % 10)) * repetitions[0], (1 + (next() % 10)) * repetitions[1]];
      const constraints = Array.from({ length: 4 }, () => ({
        available: next() % 4,
        coefficients: [
          (Number(next() % 7) - 3) * repetitions[0],
          (Number(next() % 7) - 3) * repetitions[1],
        ],
      }));
      const edges = [
        ...constraints,
        { available: 1, coefficients: [1, 0] },
        { available: 1, coefficients: [0, 1] },
        { available: 0, coefficients: [-1, 0] },
        { available: 0, coefficients: [0, -1] },
      ];
      let best = 0;
      for (let i = 0; i < edges.length; i++)
        for (let j = i + 1; j < edges.length; j++) {
          const [a, b] = edges[i].coefficients;
          const [c, d] = edges[j].coefficients;
          const determinant = a * d - b * c;
          if (determinant === 0) continue;
          const x = (edges[i].available * d - b * edges[j].available) / determinant;
          const y = (a * edges[j].available - edges[i].available * c) / determinant;
          if (
            edges.every(
              (edge) => edge.coefficients[0] * x + edge.coefficients[1] * y <= edge.available + 1e-8
            )
          )
            best = Math.max(best, x * value[0] + y * value[1]);
        }
      const result = feasibleProduction({
        activities: repetitions.flatMap((count, group) =>
          Array.from({ length: count }, (_, i) => ({
            id: `${group}:${i}`,
            value: value[group] / count,
          }))
        ),
        constraints: constraints.map((constraint) => ({
          available: constraint.available,
          coefficients: repetitions.flatMap((count, group) =>
            Array(count).fill(constraint.coefficients[group] / count)
          ),
        })),
      });
      const objective = result.reduce((sum, fraction, i) => {
        const group = i < repetitions[0] ? 0 : 1;
        return sum + (fraction * value[group]) / repetitions[group];
      }, 0);
      expect(objective).toBeCloseTo(best, 6);
    }
  });
});

describe("production reconciliation residuals", () => {
  it("trims a rounding overdraw on a fully spent resource instead of stopping the turn", () => {
    const constraints = [{ available: 0, coefficients: [424] }];
    const result = reconcileProduction([2e-9], constraints);
    expect(result[0]).toBe(0);
  });

  it("trims consumers when a binding input is over by a small residual", () => {
    const constraints = [{ available: 10, coefficients: [5, 5.000001] }];
    const result = reconcileProduction([1, 1], constraints);
    const used = 5 * result[0] + 5.000001 * result[1];
    expect(used).toBeLessThanOrEqual(10 + 1e-9 * 11);
  });

  it("repairs a pivot residual of a few millionths of the row scale", () => {
    // Seen on a large row (scale ~29k): used 0.06 against available 0.
    const constraints = [{ available: 0, coefficients: [29346, 1] }];
    const result = reconcileProduction([2.03e-6, 0], constraints);
    expect(29346 * result[0] + result[1]).toBeLessThanOrEqual(29346 * 1e-9);
  });

  it("scales everything down for a gross overdraw rather than failing the turn", () => {
    const constraints = [
      { available: 1, coefficients: [5, 5] },
      { available: 0, coefficients: [-3, 1] },
    ];
    const result = reconcileProduction([1, 1], constraints);
    expect(5 * result[0] + 5 * result[1]).toBeLessThanOrEqual(1 + 1e-9 * 10);
    expect(-3 * result[0] + result[1]).toBeLessThanOrEqual(1e-9 * 10);
    expect(result.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it("leaves a feasible plan untouched", () => {
    const result = reconcileProduction([0.5, 0.25], [{ available: 10, coefficients: [5, 5] }]);
    expect(result).toEqual([0.5, 0.25]);
  });
});

describe("pivot limit", () => {
  it("returns a feasible plan instead of failing when the pivot limit runs out", () => {
    const constraints = [
      { available: 10, coefficients: [3, 4, 5] },
      { available: 6, coefficients: [2, 1, 4] },
    ];
    const before = productionRepairStats.nonConverged;
    const result = feasibleProduction({
      activities: [
        { id: "a", value: 5 },
        { id: "b", value: 4 },
        { id: "c", value: 7 },
      ],
      constraints,
      maximumPivots: 1,
    });
    expect(productionRepairStats.nonConverged).toBe(before + 1);
    for (const c of constraints) {
      const used = c.coefficients.reduce((s, v, j) => s + v * result[j], 0);
      expect(used).toBeLessThanOrEqual(c.available + 1e-9);
    }
    expect(result.every((v) => v >= 0 && v <= 1)).toBe(true);
  });
});

describe("degenerate rows", () => {
  it("still finds the optimum on a heavily degenerate problem without using the fallback", () => {
    const before = productionRepairStats.nonConverged;
    // Many tied, zero-slack rows: a <= b, b <= c, c <= d and so on, all at limit 0.
    const n = 12;
    const constraints = Array.from({ length: n - 1 }, (_, i) => ({
      available: 0,
      coefficients: Array.from({ length: n }, (_, j) => (j === i ? 1 : j === i + 1 ? -1 : 0)),
    }));
    const result = feasibleProduction({
      activities: Array.from({ length: n }, (_, j) => ({ id: `a${j}`, value: 1 + j })),
      constraints,
    });
    expect(productionRepairStats.nonConverged).toBe(before);
    for (const v of result) expect(v).toBeCloseTo(1, 6);
  });
});
