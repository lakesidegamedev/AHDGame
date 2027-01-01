import { describe, expect, it } from "vitest";
import { computeSectorRedistributionPool } from "./sectorDiversificationRebalance";

describe("folded monopoly charges", () => {
  it("collects an older charge below the new threshold and pays it to rivals", () => {
    const pool = computeSectorRedistributionPool([
      { sectorId: "leader", hourlyRevenue: 1000, nationalSharePct: 40, extraChargeRate: 0.01 },
      { sectorId: "rival", hourlyRevenue: 500, nationalSharePct: 10 },
    ]);
    expect(pool.surchargeBySectorId.get("leader")).toBeCloseTo(10);
    expect(pool.creditBySectorId.get("rival")).toBeCloseTo(10);
  });

  it("charges a local monopolist that is still a national challenger", () => {
    const pool = computeSectorRedistributionPool([
      { sectorId: "local", hourlyRevenue: 100, nationalSharePct: 10, extraChargeRate: 0.05 },
    ]);
    expect(pool.surchargeBySectorId.get("local")).toBeCloseTo(5);
    expect(pool.creditBySectorId.get("local")).toBeCloseTo(5);
  });
});
