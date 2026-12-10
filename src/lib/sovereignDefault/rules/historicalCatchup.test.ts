import { describe, expect, it } from "vitest";
import { historicalCatchupRetention, type HistoricalDefaultCatchupPlan } from "./historicalCatchup";

const plan: HistoricalDefaultCatchupPlan = {
  worldId: "fixture",
  firstTurn: 100,
  resolutions: [
    { countryId: "US", defaultTurn: 50, choice: "repudiate" },
    { countryId: "JP", defaultTurn: 30, choice: "restructure" },
  ],
};
const repudiation = { lastDefaultTurn: 50, crisisChoice: "repudiate" } as const;
const restructuring = { lastDefaultTurn: 30, crisisChoice: "restructure" } as const;

describe("historical default GDP catch-up", () => {
  it.each([
    ["US", repudiation, 0.88],
    ["JP", restructuring, 0.94],
  ] as const)("compounds exactly 96 installments for %s", (country, history, target) => {
    const installments = Array.from({ length: 96 }, (_, index) =>
      historicalCatchupRetention(plan, "fixture", country, history, 100 + index)
    );
    expect(installments.every((retention) => retention < 1)).toBe(true);
    expect(installments.reduce((product, retention) => product * retention, 1)).toBeCloseTo(
      target,
      12
    );
    expect(historicalCatchupRetention(plan, "fixture", country, history, 99)).toBe(1);
    expect(historicalCatchupRetention(plan, "fixture", country, history, 196)).toBe(1);
  });

  it("skips a different world, unrelated country, and changed resolution", () => {
    expect(historicalCatchupRetention(plan, "new-world", "US", repudiation, 100)).toBe(1);
    expect(historicalCatchupRetention(plan, "fixture", "CA", repudiation, 100)).toBe(1);
    expect(
      historicalCatchupRetention(
        plan,
        "fixture",
        "US",
        { ...repudiation, lastDefaultTurn: 80 },
        100
      )
    ).toBe(1);
    expect(
      historicalCatchupRetention(
        plan,
        "fixture",
        "US",
        { ...repudiation, crisisChoice: "restructure" },
        100
      )
    ).toBe(1);
  });

  it("honors the stop turn and requires the acute period to have elapsed before the schedule", () => {
    const stopped = { ...plan, stopBeforeTurn: 102 };
    expect(historicalCatchupRetention(stopped, "fixture", "US", repudiation, 101)).toBeLessThan(1);
    expect(historicalCatchupRetention(stopped, "fixture", "US", repudiation, 102)).toBe(1);
    expect(
      historicalCatchupRetention({ ...plan, firstTurn: 53 }, "fixture", "US", repudiation, 55)
    ).toBe(1);
  });
});
