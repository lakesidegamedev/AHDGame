import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/gameState", () => ({
  getCachedGameStateCore: vi.fn().mockResolvedValue({ currentTurn: 12 }),
}));
vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/bonds/marketPool", () => ({
  loadBondQuote: vi.fn().mockResolvedValue({
    bidPerUnit: 980,
    askPerUnit: 1_020,
    depthUnitsAtBid: 50,
  }),
}));

function cursor<T>(rows: T[]) {
  const value = {
    project: () => value,
    sort: () => value,
    toArray: async () => rows,
  };
  return value;
}

describe("GET /api/bonds/[bondId] institutional ownership", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    for (const collection of ["bonds", "indexFunds", "npps", "bondHistory"]) {
      db.collection(collection);
    }
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it.each([
    [60, 0],
    [62, -2],
    [58, 2],
  ])(
    "reconciles all ownership sources with %i units in the float",
    async (publicFloat, discrepancy) => {
      const bondId = new ObjectId();
      const issuerId = new ObjectId();
      const fundId = new ObjectId();
      const nppId = new ObjectId();
      db.collectionMocks.bonds.findOne.mockResolvedValue({
        _id: bondId,
        issuerType: "sovereign",
        corporationId: issuerId,
        countryId: "US",
        currencyCode: "USD",
        issuerName: "United States",
        faceValue: 1_000,
        couponRate: 5,
        maturityTurns: 48,
        issuedAtTurn: -36,
        maturityTurn: 12,
        marketPrice: 1,
        totalIssued: 100_000,
        publicFloat,
        holders: [{ fundId, units: 20 }, { nppId, units: 10 }, { units: 5 }],
        centralBankHoldings: 5,
        restructureHaircutPercent: 0.4,
        originalTotalIssued: 100_000,
        defaulted: false,
        defaultedAtTurn: null,
        matured: false,
      });
      db.collectionMocks.indexFunds.find.mockReturnValue(
        cursor([
          {
            _id: fundId,
            name: "United States Bond Fund",
            slug: "us-bond-fund",
            scope: "country",
            countryId: "US",
          },
        ])
      );
      db.collectionMocks.npps.find.mockReturnValue(
        cursor([
          {
            _id: nppId,
            name: "Institutional Investor",
            sequentialId: 44,
            avatarUrl: "/npp.png",
          },
        ])
      );
      db.collectionMocks.bondHistory.find.mockReturnValue(cursor([]));

      const { GET } = await import("./route");
      db.collection("federalBudget")
        .find()
        .toArray.mockResolvedValue([
          {
            _id: "federal",
            creditRating: "CCC",
            sovereignCrisisState: "recovering",
            lastDefaultTurn: 8,
          },
        ]);
      const response = await GET(new Request(`http://localhost/api/bonds/${bondId}`), {
        params: Promise.resolve({ bondId: bondId.toString() }),
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        bond: {
          heldUnits: number;
          totalUnits: number;
          totalIssued: number;
          faceValue: number;
          publicFloat: number;
          publicFloatPercentage: number;
          ownership: { unidentifiedUnits: number; unitDiscrepancy: number };
          sovereignRisk: unknown;
        };
        holders: Array<{ type: string; name: string; units: number; percentage: number }>;
      };
      expect(body.bond).toMatchObject({
        heldUnits: 40,
        totalUnits: 100,
        totalIssued: 100_000,
        faceValue: 1_000,
        publicFloat,
        ownership: { unidentifiedUnits: 5, unitDiscrepancy: discrepancy },
      });
      expect(body.bond.publicFloatPercentage).toBeCloseTo(publicFloat);
      const visibleUnits = body.holders.reduce((sum, holder) => sum + holder.units, 0);
      expect(visibleUnits + body.bond.ownership.unidentifiedUnits).toBe(body.bond.heldUnits);
      expect(
        visibleUnits + body.bond.ownership.unidentifiedUnits + body.bond.publicFloat + discrepancy
      ).toBe(body.bond.totalUnits);
      expect(body.holders.map((holder) => holder.percentage)).toEqual([20, 10, 5]);
      expect(body.bond.sovereignRisk).toEqual({
        creditRating: "CCC",
        crisisState: "recovering",
        lastDefaultTurn: 8,
      });
      expect(body.holders).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "fund", name: "United States Bond Fund", units: 20 }),
          expect.objectContaining({ type: "npp", name: "Institutional Investor", units: 10 }),
          expect.objectContaining({ type: "central_bank", units: 5 }),
        ])
      );
    }
  );
});
