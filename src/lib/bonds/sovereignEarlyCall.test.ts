import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { callExcessCashSovereignBonds } from "./sovereignEarlyCall";

describe("callExcessCashSovereignBonds", () => {
  it("uses resetNationalTreasuries cash for v2 countries and treasuryCashLocal for legacy countries", async () => {
    const db = createMockDb();
    db.collection("federalBudget");
    db.collection("bonds");

    const deBondId = new ObjectId();
    const caBondId = new ObjectId();
    const frBondId = new ObjectId();

    db.collectionMocks.federalBudget.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "DE",
          countryId: "DE",
          gdp: 1000,
          revenue: { total: 300 },
          spending: { total: 200 },
          debt: { principal: 200 },
          treasuryCashLocal: 900,
          treasuryBalance: 900,
        },
        {
          _id: "CA",
          countryId: "CA",
          gdp: 1000,
          revenue: { total: 300 },
          spending: { total: 200 },
          debt: { principal: 200 },
          treasuryCashLocal: 0, // ignored because CA has a resetNationalTreasuries target
          treasuryBalance: -500,
        },
        {
          _id: "FR",
          countryId: "FR",
          gdp: 1000,
          revenue: { total: 100 },
          spending: { total: 300 },
          debt: { principal: 500 },
          treasuryCashLocal: 100,
          treasuryBalance: -400,
        },
      ]),
    });

    db.collectionMocks.bonds.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: deBondId,
          countryId: "DE",
          totalIssued: 100,
          couponRate: 12.26,
          issuedAtTurn: 100,
          maturityTurn: 1500,
          matured: false,
          defaulted: false,
        },
        {
          _id: caBondId,
          countryId: "CA",
          totalIssued: 100,
          couponRate: 10.66,
          issuedAtTurn: 100,
          maturityTurn: 1400,
          matured: false,
          defaulted: false,
        },
        {
          _id: frBondId,
          countryId: "FR",
          totalIssued: 100,
          couponRate: 14,
          issuedAtTurn: 100,
          maturityTurn: 1400,
          matured: false,
          defaulted: false,
        },
      ]),
    });

    db.collectionMocks.bonds.bulkWrite = vi.fn().mockResolvedValue({ modifiedCount: 2 });

    const result = await callExcessCashSovereignBonds(
      db as never,
      500,
      new Map([["CA", { cashLocal: 800 }]])
    );

    expect(result.calledCount).toBe(2);
    expect(result.calledBondIds.sort()).toEqual(
      [deBondId.toHexString(), caBondId.toHexString()].sort()
    );
    expect(db.collectionMocks.bonds.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = db.collectionMocks.bonds.bulkWrite.mock.calls[0]?.[0];
    expect(ops).toHaveLength(2);
    expect(ops[0].updateOne.update.$set).toMatchObject({
      maturityTurn: 500,
      earlyCalledAtTurn: 500,
    });
    expect(ops[0].updateOne.filter).toMatchObject({
      issuerType: "sovereign",
      matured: false,
      defaulted: false,
      sovereignMaturityClaim: { $exists: false },
    });
  });

  it("no-ops cleanly when no bonds qualify", async () => {
    const db = createMockDb();
    db.collection("federalBudget");
    db.collection("bonds");
    db.collectionMocks.federalBudget.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks.bonds.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    db.collectionMocks.bonds.bulkWrite = vi.fn();

    const result = await callExcessCashSovereignBonds(db as never, 500, new Map());
    expect(result).toEqual({ calledCount: 0, calledBondIds: [] });
    expect(db.collectionMocks.bonds.bulkWrite).not.toHaveBeenCalled();
  });
});
