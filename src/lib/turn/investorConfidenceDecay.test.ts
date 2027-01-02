import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { INVESTOR_CONFIDENCE_BASELINE } from "@/lib/nationalization/constants";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

function cursor<T>(rows: T[]) {
  return {
    toArray: vi.fn().mockResolvedValue(rows),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
}

describe("processInvestorConfidenceDecay", () => {
  let db: MockDb;
  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("federalBudget");
    db.collection("macroMetrics").find.mockReturnValue(cursor([]));
    db.collection("centralBanks").find.mockReturnValue(cursor([]));
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("moves a depressed country's confidence toward baseline and skips baseline ones", async () => {
    db.collectionMocks.federalBudget.find.mockReturnValue(
      cursor([
        { countryId: "US", investorConfidence: 40 },
        { countryId: "UK", investorConfidence: INVESTOR_CONFIDENCE_BASELINE },
        { countryId: "DE" }, // no value ⇒ baseline ⇒ skipped
      ])
    );

    const { processInvestorConfidenceDecay } = await import("./investorConfidenceDecay");
    db.collectionMocks.federalBudget.bulkWrite.mockResolvedValue({ modifiedCount: 1 });
    const result = await processInvestorConfidenceDecay(5);

    expect(result.countriesHealed).toBe(1);
    const call = db.collectionMocks.federalBudget.bulkWrite.mock.calls[0][0];
    expect(call).toHaveLength(1);
    expect(call[0].updateOne.filter).toEqual({
      countryId: "US",
      investorConfidence: 40,
      investorConfidenceUpdatedAtTurn: { $ne: 5 },
    });
    expect(call[0].updateOne.update.$set.investorConfidence).toBeGreaterThan(40);
    expect(call[0].updateOne.update.$set.investorConfidence).toBeLessThanOrEqual(
      INVESTOR_CONFIDENCE_BASELINE
    );
  });

  it("is a no-op when no country is below baseline", async () => {
    db.collectionMocks.federalBudget.find.mockReturnValue(cursor([]));
    const { processInvestorConfidenceDecay } = await import("./investorConfidenceDecay");
    const result = await processInvestorConfidenceDecay(5);
    expect(result.countriesHealed).toBe(0);
    expect(db.collectionMocks.federalBudget.bulkWrite).not.toHaveBeenCalled();
  });

  it("lowers confidence where regional mood is poor and the central bank is distrusted", async () => {
    db.collectionMocks.federalBudget.find.mockReturnValue(
      cursor([{ countryId: "CN" }, { countryId: "US" }])
    );
    db.collectionMocks.macroMetrics.find.mockReturnValue(
      cursor([
        { countryId: "CN", economic: { investorConfidence: { value: 50 } } },
        { countryId: "US", economic: { investorConfidence: { value: 90 } } },
      ])
    );
    db.collectionMocks.centralBanks.find.mockReturnValue(
      cursor([
        { _id: "CN", chairInfamy: 100 },
        { _id: "US", chairInfamy: 70 },
      ])
    );
    db.collectionMocks.federalBudget.bulkWrite.mockResolvedValue({ modifiedCount: 1 });
    const { processInvestorConfidenceDecay } = await import("./investorConfidenceDecay");
    await processInvestorConfidenceDecay(5);

    const ops = db.collectionMocks.federalBudget.bulkWrite.mock.calls[0][0];
    expect(ops).toHaveLength(1);
    expect(ops[0].updateOne.filter.countryId).toBe("CN");
    // Target is 7.5 below the baseline; one turn covers a twentieth of it.
    expect(ops[0].updateOne.update.$set.investorConfidence).toBeCloseTo(
      INVESTOR_CONFIDENCE_BASELINE - 0.375,
      6
    );
  });
});
