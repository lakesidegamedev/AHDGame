import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { promoteEconomyToNational } from "./promoteEconomyToNational";
import { DEFAULT_EXIT_TERMS } from "@/lib/referendum/rules/exitNegotiation";
import { sovereignDebtTerms } from "@/lib/bonds/sovereignPrincipal";

const cursorOf = <T>(docs: T[]) => ({ toArray: vi.fn().mockResolvedValue(docs) });

describe("promoteEconomyToNational", () => {
  let db: MockDb;
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    // States: SCO gdp 200, rump-UK gdp 800 → weight 0.2.
    db.collection("states").find.mockReturnValue(
      cursorOf([
        { _id: "LOT", countryId: "SCO", gdp: 200 },
        { _id: "LON", countryId: "UK", gdp: 800 },
      ])
    );
  });

  function seedUkBudget() {
    db.collection("federalBudget").findOne.mockImplementation(async (q: { _id: string }) =>
      q._id === "UK"
        ? {
            _id: "UK",
            countryId: "UK",
            fiscalYear: 2020,
            taxBases: { income: 1000, corporate: 500 },
            taxRates: { income: 20 }, // rate — must NOT scale
            treasuryBalance: -500,
            debt: { principal: 500, interestRate: 3, ceiling: 9000 },
            gdp: 1000,
            currencyCode: "GBP",
          }
        : null
    );
    // The bond ledger backs the seeded stock: one sovereign series at 500
    // face, so each side's principal splits off the ledger, never the cash.
    db.collection("bonds").find.mockReturnValue(
      cursorOf([
        {
          issuerType: "sovereign",
          countryId: "UK",
          totalIssued: 500,
          matured: false,
          defaulted: false,
        },
      ])
    );
  }

  it("stands up the new budget at the GDP-share weight and debits the UK", async () => {
    seedUkBudget();
    await promoteEconomyToNational(db as unknown as Db, "UK", "SCO");

    const newBudget = db.collectionMocks["federalBudget"]!.insertOne.mock.calls[0][0] as {
      _id: string;
      countryId: string;
      currencyCode: string;
      taxBases: { income: number; corporate: number };
      taxRates: { income: number };
      treasuryBalance: number;
      debt: { principal: number; interestRate: number };
    };
    expect(newBudget._id).toBe("SCO");
    expect(newBudget.currencyCode).toBe("GBP");
    expect(newBudget.taxBases.income).toBeCloseTo(200, 6); // 0.2 × 1000
    expect(newBudget.taxBases.corporate).toBeCloseTo(100, 6);
    expect(newBudget.treasuryBalance).toBeCloseTo(-100, 6);
    // Principal is the GDP-share slice of the split bond stock (0.2 x 500
    // face), not of the cash balance; the service terms refresh off the new
    // stock rather than copying the UK rate.
    expect(newBudget.debt.principal).toBeCloseTo(100, 6);
    expect(newBudget.debt.interestRate).toBe(sovereignDebtTerms(100, { gdp: 200 }).interestRate);
    expect(newBudget.taxRates.income).toBe(20); // rate copied

    const [, update] = db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0];
    const set = (update as { $set: Record<string, unknown> }).$set;
    expect((set.taxBases as { income: number }).income).toBeCloseTo(800, 6); // UK keeps 0.8
    expect(set.treasuryBalance).toBeCloseTo(-400, 6);
    expect(set["debt.principal"]).toBeCloseTo(400, 6);
  });

  it("conserves each magnitude: Σ(UK_after, new) === UK_before", async () => {
    seedUkBudget();
    await promoteEconomyToNational(db as unknown as Db, "UK", "SCO");
    const newB = db.collectionMocks["federalBudget"]!.insertOne.mock.calls[0][0] as {
      taxBases: { income: number };
      treasuryBalance: number;
      debt: { principal: number };
    };
    const set = (
      db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0][1] as {
        $set: Record<string, unknown>;
      }
    ).$set;
    expect(newB.taxBases.income + (set.taxBases as { income: number }).income).toBeCloseTo(1000, 6);
    expect(newB.treasuryBalance + (set.treasuryBalance as number)).toBeCloseTo(-500, 6);
    expect(newB.debt.principal + (set["debt.principal"] as number)).toBeCloseTo(500, 6);
  });

  it("splits debt, cash and the economy by their own shares, and conserves each", async () => {
    seedUkBudget();
    const uk = await db.collection("federalBudget").findOne({ _id: "UK" });
    db.collection("federalBudget").findOne.mockImplementation(async (q: { _id: string }) =>
      q._id === "UK" ? { ...uk, treasuryBalance: 1000, treasuryCashLocal: 1000 } : null
    );
    await promoteEconomyToNational(db as unknown as Db, "UK", "SCO", 10, {
      ...DEFAULT_EXIT_TERMS,
      debtSharePct: 50,
      treasuryAssetSplitPct: 150,
      militaryBaseLease: "lease_5yr",
      currencyTransition: "keep_union_peg",
    });
    const created = db.collectionMocks["federalBudget"]!.insertOne.mock.calls[0][0];
    const set = db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0][1].$set;
    // Rent: 3% of 1000 GDP is the defense line, a fifth of it, 5% a year for five years.
    const rent = Math.round(1000 * 0.03 * 0.2 * 0.05 * 5);
    expect(created.gdp).toBeCloseTo(200, 6);
    expect(created.debt.principal).toBeCloseTo(50, 6);
    expect(created.treasuryCashLocal).toBeCloseTo(300 + rent, 6);
    expect(created.treasuryCashLocal + set.treasuryCashLocal).toBeCloseTo(1000, 6);
    expect(created.treasuryBalance + set.treasuryBalance).toBeCloseTo(1000, 6);
    expect(created.debt.principal + set["debt.principal"]).toBeCloseTo(500, 6);
    expect(created.investorConfidence).toBeLessThan(100);
  });

  it("carries issued debt without copying the UK's pending issuance or receipt witnesses", async () => {
    seedUkBudget();
    db.collection("bonds").find.mockReturnValue(
      cursorOf([
        {
          countryId: "UK",
          issuerType: "sovereign",
          issuerName: "United Kingdom",
          totalIssued: 500,
          publicFloat: 0.5,
          holders: [],
          matured: false,
          defaulted: false,
          requestedUnits: 10,
          unsoldUnits: 9.5,
          primaryUnderwriting: { bankId: "existing" },
          settledKeys: ["old"],
        },
      ])
    );
    await promoteEconomyToNational(db as unknown as Db, "UK", "SCO");
    const moved = db.collectionMocks.bonds.insertMany.mock.calls[0][0][0];
    expect(moved).toMatchObject({ countryId: "SCO", issuerName: "Scotland", totalIssued: 100 });
    expect(moved).not.toHaveProperty("unsoldUnits");
    expect(moved).not.toHaveProperty("requestedUnits");
    expect(moved).not.toHaveProperty("primaryUnderwriting");
    expect(moved).not.toHaveProperty("settledKeys");
    const source = db.collectionMocks.bonds.bulkWrite.mock.calls[0][0][0].updateOne.update.$set;
    expect(source).not.toHaveProperty("unsoldUnits");
  });
  it.each(["bankTreasuryTradeId", "saleIntentId"])(
    "defers a split while a holder has a pending %s",
    async (field) => {
      seedUkBudget();
      db.collection("bonds").find.mockReturnValue(
        cursorOf([{ totalIssued: 500, holders: [{ units: 1, [field]: "pending" }] }])
      );
      await expect(promoteEconomyToNational(db as unknown as Db, "UK", "SCO")).rejects.toThrow(
        "holder settlement"
      );
      expect(db.collectionMocks.federalBudget.insertOne).not.toHaveBeenCalled();
    }
  );
  it.each(["pendingMoneyMoveReceipt", "pendingSettlementProjection"])(
    "defers a split while a bond has an unfinished %s",
    async (field) => {
      seedUkBudget();
      db.collection("bonds").find.mockReturnValue(
        cursorOf([{ totalIssued: 500, holders: [], [field]: { key: "pending" } }])
      );
      await expect(promoteEconomyToNational(db as unknown as Db, "UK", "SCO")).rejects.toThrow(
        "cash receipt"
      );
      expect(db.collectionMocks.federalBudget.insertOne).not.toHaveBeenCalled();
    }
  );
  it("is a no-op when the new country's budget already exists", async () => {
    db.collection("federalBudget").findOne.mockResolvedValue({ _id: "SCO", countryId: "SCO" });
    await promoteEconomyToNational(db as unknown as Db, "UK", "SCO");
    expect(db.collectionMocks["federalBudget"]!.insertOne).not.toHaveBeenCalled();
  });

  it("a replay after a completed split converges without a second insert or debit", async () => {
    seedUkBudget();
    await promoteEconomyToNational(db as unknown as Db, "UK", "SCO");
    const inserted = db.collectionMocks["federalBudget"]!.insertOne.mock.calls[0][0];
    const updatesAfterFirst = db.collectionMocks["federalBudget"]!.updateOne.mock.calls.length;

    // The crash landed after every write: the SCO budget now exists.
    db.collection("federalBudget").findOne.mockImplementation(async (q: { _id: string }) =>
      q._id === "SCO" ? inserted : null
    );
    await promoteEconomyToNational(db as unknown as Db, "UK", "SCO");

    expect(db.collectionMocks["federalBudget"]!.insertOne).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks["federalBudget"]!.updateOne.mock.calls).toHaveLength(
      updatesAfterFirst
    );
  });
});
