import { describe, expect, it } from "vitest";
import {
  classifyMaturityBucket,
  routeOpenMarketOrder,
  summarizeSovereignCurve,
  type RoutableSovereignBond,
} from "./openMarketRouter";

const BONDS: RoutableSovereignBond[] = [
  {
    _id: "b-short-1",
    couponRate: 3.0,
    maturityTurn: 20, // 10 turns left -> short
    marketPrice: 1.0,
    publicFloat: 50, // $50,000
    centralBankHoldings: 20,
    totalIssued: 100_000,
    qeSupportRatio: 0.2,
  },
  {
    _id: "b-short-2",
    couponRate: 3.2,
    maturityTurn: 30, // 20 turns left -> short
    marketPrice: 1.0,
    publicFloat: 80, // $80,000
    centralBankHoldings: 10,
    totalIssued: 100_000,
    qeSupportRatio: 0.1,
  },
  {
    _id: "b-med-1",
    couponRate: 3.5,
    maturityTurn: 60, // 50 turns left -> medium
    marketPrice: 0.95,
    publicFloat: 100, // $95,000
    centralBankHoldings: 40,
    totalIssued: 200_000,
    qeSupportRatio: 0.2,
  },
  {
    _id: "b-long-1",
    couponRate: 4.0,
    maturityTurn: 130, // 120 turns left -> long
    marketPrice: 0.9,
    publicFloat: 200, // $180,000
    centralBankHoldings: 50,
    totalIssued: 300_000,
    qeSupportRatio: 0.16,
  },
];

describe("openMarketRouter", () => {
  it("classifies remaining turns into short, medium, and long buckets", () => {
    expect(classifyMaturityBucket(12)).toBe("short");
    expect(classifyMaturityBucket(24)).toBe("short");
    expect(classifyMaturityBucket(25)).toBe("medium");
    expect(classifyMaturityBucket(72)).toBe("medium");
    expect(classifyMaturityBucket(73)).toBe("long");
  });

  it("auto-routes dollar QE across multiple short-maturity series in maturity order", () => {
    const plan = routeOpenMarketOrder({
      operation: "qe",
      targetAmount: 90_000,
      bucket: "short",
      currentTurn: 10,
      bonds: BONDS,
    });

    expect(plan.legs).toHaveLength(2);
    expect(plan.legs[0].bondId).toBe("b-short-1");
    expect(plan.legs[0].units).toBe(50);
    expect(plan.legs[1].bondId).toBe("b-short-2");
    expect(plan.legs[1].units).toBe(40);
    expect(plan.totalConsideration).toBe(90_000);
    expect(plan.totalMoneySupplyDelta).toBe(90_000);
    expect(plan.unfilledAmount).toBe(0);
  });

  it("caps QT orders by bond pool cash and central-bank holdings", () => {
    const plan = routeOpenMarketOrder({
      operation: "qt",
      targetAmount: 100_000,
      bucket: "all",
      currentTurn: 10,
      bonds: BONDS,
      maxPoolConsideration: 25_000,
    });

    expect(plan.totalConsideration).toBe(25_000);
    expect(plan.totalMoneySupplyDelta).toBe(-25_000);
    expect(plan.unfilledAmount).toBe(75_000);
    expect(plan.legs[0].bondId).toBe("b-short-1");
    expect(plan.legs[0].units).toBe(20);
    expect(plan.legs[1].bondId).toBe("b-short-2");
    expect(plan.legs[1].units).toBe(5);
  });

  it("reconciles short + medium + long curve summaries to the all bucket", () => {
    const summary = summarizeSovereignCurve(BONDS, 10);
    const byBucket = new Map(summary.map((row) => [row.bucket, row]));
    const parts = [byBucket.get("short")!, byBucket.get("medium")!, byBucket.get("long")!];
    const all = byBucket.get("all")!;

    expect(parts.reduce((s, r) => s + r.seriesCount, 0)).toBe(all.seriesCount);
    expect(parts.reduce((s, r) => s + r.availableBuyUnits, 0)).toBe(all.availableBuyUnits);
    expect(parts.reduce((s, r) => s + r.availableBuyValue, 0)).toBeCloseTo(
      all.availableBuyValue,
      2
    );
    expect(parts.reduce((s, r) => s + r.availableSellUnits, 0)).toBe(all.availableSellUnits);
    expect(parts.reduce((s, r) => s + r.availableSellValue, 0)).toBeCloseTo(
      all.availableSellValue,
      2
    );
  });
});
