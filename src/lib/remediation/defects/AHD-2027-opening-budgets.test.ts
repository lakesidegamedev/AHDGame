import { ObjectId, type Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { HealContext } from "../types";

vi.mock("@/lib/budget/revenue", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/budget/revenue")>()),
  refreshNationalBudgetRevenue: vi.fn().mockResolvedValue(0),
}));

import { defect } from "./AHD-2027-opening-budgets";

const ctx: HealContext = { env: "prod", dryRun: false, now: new Date("2027-01-02T00:00:00Z") };
const holder = { fundId: new ObjectId(), units: 10, avgCostPerUnit: 1000 };

function world(currentTurn: number, preset = "2027-default") {
  const memory = createInMemoryDb();
  memory.seed("gameState", [{ _id: "current", currentTurn, preset }]);
  memory.seed("federalBudget", [
    { _id: "GR", countryId: "GR", creditRating: "BB" },
    {
      _id: "UKR",
      countryId: "UKR",
      creditRating: "CCC",
      baselineSpendingByCategory: { defense: 1 },
      baselineStateGrants: 1,
      otherRevenueGdpShareBaseline: 0.12,
      gdp: 100,
      surplus: -30,
    },
    {
      _id: "AU",
      countryId: "AU",
      baselineSpendingByCategory: { defense: 1 },
      baselineStateGrants: 1,
      gdp: 100,
      surplus: -13,
    },
    // Already inside the limit: left as its government has it.
    {
      _id: "IN",
      countryId: "IN",
      baselineSpendingByCategory: { defense: 1 },
      baselineStateGrants: 1,
      gdp: 100,
      surplus: -5,
    },
    { _id: "federal", countryId: "US", programCostsExcludeGrants: true },
  ]);
  memory.seed("centralBanks", []);
  const bond = {
    issuerType: "sovereign",
    faceValue: 1000,
    couponRate: 10,
    maturityTurns: 240,
    issuedAtTurn: -12,
    maturityTurn: 228,
    marketPrice: 1,
    reconcile: true,
    matured: false,
    defaulted: false,
  };
  memory.seed("bonds", [
    {
      ...bond,
      _id: new ObjectId(),
      countryId: "GR",
      totalIssued: 100_000,
      publicFloat: 90,
      holders: [holder],
    },
    {
      ...bond,
      _id: new ObjectId(),
      countryId: "UKR",
      totalIssued: 50_000,
      publicFloat: 50,
      holders: [],
    },
    // Sold since opening at the going rate: not an opening bond.
    {
      ...bond,
      _id: new ObjectId(),
      countryId: "GR",
      issuedAtTurn: 12,
      totalIssued: 5_000,
      publicFloat: 5,
      holders: [],
    },
  ]);
  return memory as unknown as Db;
}

describe("2027 opening budgets repair", () => {
  let db: Db;
  beforeEach(() => {
    db = world(24);
  });

  it("reprices only unsold opening debt and keeps every holder's coupon", async () => {
    const plan = await defect.plan(db, ctx);
    expect(plan.affected).toBe(4);
    expect(plan.moneyDelta).toBe(0);
    await defect.apply(db, plan, ctx);
    const greek = await db.collection("bonds").find({ countryId: "GR" }).toArray();
    expect(greek).toHaveLength(3);
    const held = greek.find((b) => b.holders.length > 0)!;
    expect(held).toMatchObject({ couponRate: 10, totalIssued: 10_000, publicFloat: 0 });
    const repriced = greek.find((b) => b.couponRate < 10)!;
    expect(repriced.couponRate).toBeCloseTo(2.53, 6);
    expect(repriced).toMatchObject({ totalIssued: 90_000, publicFloat: 90 });
    expect(repriced.marketPrice).toBeLessThan(1);
    expect(greek.reduce((sum, b) => sum + b.totalIssued, 0)).toBe(105_000);
    expect(await defect.verify(db, ctx)).toMatchObject({ ok: true, remaining: 0 });
  });

  it("books Ukraine's support and fitted spending", async () => {
    await defect.apply(db, await defect.plan(db, ctx), ctx);
    const budget = await db.collection("federalBudget").findOne({ _id: "UKR" as never });
    expect(budget!.otherRevenueGdpShareBaseline).toBeCloseTo(0.24, 6);
    expect(budget!.baselineSpendingByCategory.defense).toBeGreaterThan(1);
  });

  it("refits only countries still past the limit", async () => {
    await defect.apply(db, await defect.plan(db, ctx), ctx);
    const book = async (id: string) =>
      (await db.collection("federalBudget").findOne({ _id: id as never }))!
        .baselineSpendingByCategory.defense;
    expect(await book("AU")).toBeGreaterThan(1);
    expect(await book("IN")).toBe(1);
    expect((await defect.detect(db, ctx)).affected).toBe(0);
  });

  it("refuses an established world and other eras", async () => {
    expect((await defect.detect(world(969), ctx)).affected).toBe(0);
    expect((await defect.detect(world(18, "1991-default"), ctx)).affected).toBe(0);
  });
});
