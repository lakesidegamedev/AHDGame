import { describe, expect, it } from "vitest";
import {
  computeSectorRedistributionPool,
  countRealOtherSectors,
  portfolioBookCenter,
} from "./sectorDiversificationRebalance";

describe("folded monopoly charges", () => {
  it("collects an older charge below the new threshold and pays it to rivals", () => {
    const pool = computeSectorRedistributionPool([
      { sectorId: "leader", hourlyRevenue: 1000, nationalSharePct: 40, extraChargeRate: 0.01 },
      { sectorId: "rival", hourlyRevenue: 500, nationalSharePct: 10 },
    ]);
    expect(pool.surchargeBySectorId.get("leader")).toBeCloseTo(10);
    expect(pool.creditBySectorId.get("rival")).toBeCloseTo(10);
  });

  it("does not pay a group back its own charge", () => {
    const pool = computeSectorRedistributionPool([
      { sectorId: "local", hourlyRevenue: 100, nationalSharePct: 10, extraChargeRate: 0.05 },
    ]);
    expect(pool.surchargeBySectorId.get("local")).toBeCloseTo(5);
    expect(pool.creditBySectorId.get("local")).toBeUndefined();
    expect(pool.unspentRemainder).toBeCloseTo(5);
  });

  it("does not pay another site of a paying group", () => {
    const pool = computeSectorRedistributionPool([
      {
        sectorId: "a",
        groupId: "g",
        hourlyRevenue: 100,
        nationalSharePct: 10,
        extraChargeRate: 0.05,
      },
      { sectorId: "b", groupId: "g", hourlyRevenue: 100, nationalSharePct: 10 },
      { sectorId: "c", groupId: "h", hourlyRevenue: 100, nationalSharePct: 10 },
    ]);
    expect(pool.creditBySectorId.get("b")).toBeUndefined();
    expect(pool.creditBySectorId.get("c")).toBeCloseTo(5);
  });

  it("offers what one capped firm leaves to the others and skips the largest groups", () => {
    const pool = computeSectorRedistributionPool([
      { sectorId: "mono", hourlyRevenue: 1000, nationalSharePct: 90, extraChargeRate: 0.05 },
      { sectorId: "tiny", hourlyRevenue: 10, nationalSharePct: 0.5 },
      { sectorId: "mid", hourlyRevenue: 300, nationalSharePct: 20 },
      { sectorId: "giant", hourlyRevenue: 300, nationalSharePct: 20, receivesAid: false },
    ]);
    expect(pool.creditBySectorId.get("giant")).toBeUndefined();
    expect(pool.creditBySectorId.get("tiny")).toBeCloseTo(3);
    expect(pool.creditBySectorId.get("mid")).toBeCloseTo(pool.totalCollected - 3);
    expect(pool.unspentRemainder).toBeCloseTo(0);
  });
});

describe("repaired book and build rules", () => {
  it("moves book value between companies without adding any", () => {
    const rows = [
      { value: 100, multiplier: 1.12 },
      { value: 300, multiplier: 1 },
      { value: 50, multiplier: 0.8 },
    ];
    const center = portfolioBookCenter(rows);
    const total = rows.reduce((sum, r) => sum + r.value * r.multiplier * center, 0);
    expect(total).toBeCloseTo(450);
    expect(portfolioBookCenter([])).toBe(1);
  });

  it("ignores a token site when counting other industries", () => {
    const sites = [
      { sectorType: "energy", revenue: 1000 },
      { sectorType: "retail", revenue: 1 },
    ];
    expect(countRealOtherSectors(sites, "energy")).toBe(0);
    expect(countRealOtherSectors([...sites, { sectorType: "media", revenue: 200 }], "energy")).toBe(
      1
    );
  });
});
