import { describe, expect, it } from "vitest";
import {
  SECTOR_PORTFOLIO_MAX_MULTIPLIER,
  SECTOR_PORTFOLIO_MIN_MULTIPLIER,
  computeSectorPortfolioBookMultiplier,
  computeSectorRedistributionPool,
  getDiversifiedChallengerBuildMultiplier,
  getMegaConcentrationCoordinationSurcharge,
  sectorConcentrationBookDiscount,
} from "./sectorDiversificationRebalance";

describe("sectorDiversificationRebalance", () => {
  it("leaves small and mid-sized single-sector corps untouched (1.0x)", () => {
    const res = computeSectorPortfolioBookMultiplier([
      { sectorType: "energy", value: 10_000_000, nationalSharePct: 12 },
    ]);
    expect(res.effectiveSectorCount).toBeCloseTo(1, 6);
    expect(res.diversificationBonus).toBe(0);
    expect(res.concentrationDiscount).toBe(0);
    expect(res.netMultiplier).toBe(1);
  });

  it("rewards genuinely diversified multi-sector portfolios", () => {
    const two = computeSectorPortfolioBookMultiplier([
      { sectorType: "energy", value: 50_000_000, nationalSharePct: 15 },
      { sectorType: "manufacturing", value: 50_000_000, nationalSharePct: 10 },
    ]);
    const four = computeSectorPortfolioBookMultiplier([
      { sectorType: "energy", value: 25_000_000, nationalSharePct: 10 },
      { sectorType: "manufacturing", value: 25_000_000, nationalSharePct: 10 },
      { sectorType: "chemicals", value: 25_000_000, nationalSharePct: 10 },
      { sectorType: "retail", value: 25_000_000, nationalSharePct: 10 },
    ]);

    expect(two.effectiveSectorCount).toBeCloseTo(2, 6);
    expect(two.netMultiplier).toBeCloseTo(1.0312, 3);
    expect(four.effectiveSectorCount).toBeCloseTo(4, 6);
    expect(four.netMultiplier).toBeCloseTo(1.0624, 3);
    expect(four.netMultiplier).toBeGreaterThan(two.netMultiplier);
  });

  it("cannot be gamed with tiny stub sectors (value-weighted N_eff)", () => {
    const stubbed = computeSectorPortfolioBookMultiplier([
      { sectorType: "technology", value: 1_000_000_000, nationalSharePct: 20 },
      { sectorType: "retail", value: 1_000_000, nationalSharePct: 1 },
      { sectorType: "agriculture", value: 1_000_000, nationalSharePct: 1 },
    ]);
    expect(stubbed.effectiveSectorCount).toBeLessThan(1.01);
    expect(stubbed.diversificationBonus).toBeLessThan(0.0005);
  });

  it("applies moderate discount to pure monopolies and softens it for diversified mega-corps", () => {
    const pureMonopoly = computeSectorPortfolioBookMultiplier([
      { sectorType: "technology", value: 100_000_000_000, nationalSharePct: 99.8 },
    ]);
    const diversifiedMega = computeSectorPortfolioBookMultiplier([
      { sectorType: "technology", value: 50_000_000_000, nationalSharePct: 95 },
      { sectorType: "energy", value: 25_000_000_000, nationalSharePct: 20 },
      { sectorType: "retail", value: 25_000_000_000, nationalSharePct: 15 },
    ]);

    expect(pureMonopoly.netMultiplier).toBeCloseTo(SECTOR_PORTFOLIO_MIN_MULTIPLIER, 2);
    expect(diversifiedMega.netMultiplier).toBeGreaterThan(pureMonopoly.netMultiplier);
    expect(diversifiedMega.netMultiplier).toBeLessThan(1);
  });

  it("stays finite and bounded on degenerate inputs", () => {
    expect(computeSectorPortfolioBookMultiplier([]).netMultiplier).toBe(1);
    expect(
      computeSectorPortfolioBookMultiplier([
        { sectorType: "energy", value: Number.NaN, nationalSharePct: 200 },
      ]).netMultiplier
    ).toBe(1);
    expect(sectorConcentrationBookDiscount(35)).toBe(0);
    expect(sectorConcentrationBookDiscount(100)).toBeCloseTo(0.28, 6);
    expect(
      computeSectorPortfolioBookMultiplier(
        Array.from({ length: 20 }, (_, i) => ({
          sectorType: `sector_${i}`,
          value: 100,
          nationalSharePct: 5,
        }))
      ).netMultiplier
    ).toBeLessThanOrEqual(SECTOR_PORTFOLIO_MAX_MULTIPLIER);
  });

  it("discounts diversified challenger builds under 20% share and charges >50% monopolies convexly", () => {
    expect(
      getDiversifiedChallengerBuildMultiplier({
        targetSectorSharePct: 0,
        distinctOtherSectorTypes: 1,
      })
    ).toBeCloseTo(0.82, 6);
    expect(
      getDiversifiedChallengerBuildMultiplier({
        targetSectorSharePct: 10,
        distinctOtherSectorTypes: 2,
      })
    ).toBeCloseTo(0.91, 6);
    expect(
      getDiversifiedChallengerBuildMultiplier({
        targetSectorSharePct: 20,
        distinctOtherSectorTypes: 3,
      })
    ).toBe(1);
    expect(
      getDiversifiedChallengerBuildMultiplier({
        targetSectorSharePct: 0,
        distinctOtherSectorTypes: 0,
      })
    ).toBe(1);

    expect(getMegaConcentrationCoordinationSurcharge(50)).toBe(0);
    expect(getMegaConcentrationCoordinationSurcharge(75)).toBeCloseTo(0.08 * Math.pow(0.5, 1.5), 6);
    expect(getMegaConcentrationCoordinationSurcharge(100)).toBeCloseTo(0.08, 6);
  });
  it("redistributes monopoly surcharges strictly zero-sum to active challengers under 25% share", () => {
    const pool = computeSectorRedistributionPool([
      { sectorId: "mono", hourlyRevenue: 1_000_000, nationalSharePct: 90 },
      { sectorId: "mid", hourlyRevenue: 200_000, nationalSharePct: 30 },
      { sectorId: "ch1", hourlyRevenue: 80_000, nationalSharePct: 8 },
      { sectorId: "ch2", hourlyRevenue: 20_000, nationalSharePct: 2 },
      { sectorId: "shell", hourlyRevenue: 0, nationalSharePct: 0 },
      { sectorId: "soe", hourlyRevenue: 500_000, nationalSharePct: 95, isStateOwned: true },
    ]);

    expect(pool.totalCollected).toBeGreaterThan(0);
    expect(pool.totalDistributed).toBeLessThanOrEqual(pool.totalCollected + 1e-6);
    expect(pool.surchargeBySectorId.has("mono")).toBe(true);
    expect(pool.surchargeBySectorId.has("soe")).toBe(false);
    expect(pool.creditBySectorId.has("mid")).toBe(false);
    expect(pool.creditBySectorId.has("shell")).toBe(false);
    // Caps payouts at +30% of each challenger's hourly revenue
    expect(pool.creditBySectorId.get("ch1")!).toBeLessThanOrEqual(80_000 * 0.3 + 1e-6);
    expect(pool.creditBySectorId.get("ch2")!).toBeLessThanOrEqual(20_000 * 0.3 + 1e-6);
    expect(pool.creditBySectorId.get("ch1")!).toBeGreaterThan(pool.creditBySectorId.get("ch2")!);
    expect(pool.totalDistributed + pool.unspentRemainder).toBeCloseTo(pool.totalCollected, 6);
  });
});
