import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { transferCorporationInvestmentHoldings } from "./transferInvestmentHoldings";

function makeMockDb({
  corporations = [],
  bonds = [],
  indexFundPositions = [],
}: {
  corporations?: Record<string, unknown>[];
  bonds?: Record<string, unknown>[];
  indexFundPositions?: Record<string, unknown>[];
}) {
  const corpUpdates: { filter: unknown; update: unknown }[] = [];
  const corpUpdateManyCalls: { filter: unknown; update: unknown }[] = [];
  const bondUpdates: { filter: unknown; update: unknown }[] = [];
  const fundUpdates: { filter: unknown; update: unknown }[] = [];
  const fundDeletes: unknown[] = [];

  const collections: Record<string, unknown> = {
    corporations: {
      find: vi.fn(() => ({
        toArray: vi.fn().mockResolvedValue(corporations),
      })),
      updateOne: vi.fn(async (filter: unknown, update: unknown) => {
        corpUpdates.push({ filter, update });
        return { modifiedCount: 1 };
      }),
      updateMany: vi.fn(async (filter: unknown, update: unknown) => {
        corpUpdateManyCalls.push({ filter, update });
        return { modifiedCount: 1 };
      }),
    },
    bonds: {
      find: vi.fn(() => ({
        toArray: vi.fn().mockResolvedValue(bonds),
      })),
      updateOne: vi.fn(async (filter: unknown, update: unknown) => {
        bondUpdates.push({ filter, update });
        return { modifiedCount: 1 };
      }),
    },
    indexFundPositions: {
      find: vi.fn((filter: { corporationId?: ObjectId }) => ({
        toArray: vi
          .fn()
          .mockResolvedValue(
            indexFundPositions.filter(
              (p) =>
                (p.units as number) > 0 &&
                (!filter?.corporationId ||
                  (p.corporationId as ObjectId).equals(filter.corporationId))
            )
          ),
      })),
      findOne: vi.fn(async (filter: { corporationId?: ObjectId; fundId?: ObjectId }) => {
        return (
          indexFundPositions.find(
            (p) =>
              (p.corporationId as ObjectId).equals(filter.corporationId!) &&
              (p.fundId as ObjectId).equals(filter.fundId!)
          ) ?? null
        );
      }),
      updateOne: vi.fn(async (filter: unknown, update: unknown) => {
        fundUpdates.push({ filter, update });
        return { modifiedCount: 1 };
      }),
      deleteOne: vi.fn(async (filter: unknown) => {
        fundDeletes.push(filter);
        return { deletedCount: 1 };
      }),
    },
  };

  return {
    db: {
      collection: (name: string) => collections[name],
    } as unknown as Db,
    corpUpdates,
    corpUpdateManyCalls,
    bondUpdates,
    fundUpdates,
    fundDeletes,
  };
}

describe("transferCorporationInvestmentHoldings", () => {
  it("transfers shares, bonds, index funds, and IMF receivables to the acquiring parent", async () => {
    const fromId = new ObjectId();
    const toId = new ObjectId();
    const thirdCorpA = new ObjectId();
    const thirdCorpB = new ObjectId();
    const otherIssuer = new ObjectId();
    const bondA = new ObjectId();
    const bondSelf = new ObjectId();
    const fundA = new ObjectId();
    const fundB = new ObjectId();
    const posFromA = new ObjectId();
    const posToA = new ObjectId();
    const posFromB = new ObjectId();
    const now = new Date("2026-12-05T15:00:00Z");

    const { db, corpUpdates, corpUpdateManyCalls, bondUpdates, fundUpdates, fundDeletes } =
      makeMockDb({
        corporations: [
          // Third corp where parent already holds shares -> merge
          {
            _id: thirdCorpA,
            shareholders: [
              { corporationId: toId, shares: 100, avgCostPerShare: 10 },
              { corporationId: fromId, shares: 100, avgCostPerShare: 20 },
            ],
          },
          // Third corp where only subsidiary held shares -> reassign
          {
            _id: thirdCorpB,
            shareholders: [{ corporationId: fromId, shares: 50, avgCostPerShare: 30 }],
          },
          // Parent itself -> return self-held shares to publicFloat
          {
            _id: toId,
            shareholders: [{ corporationId: fromId, shares: 25 }],
          },
        ],
        bonds: [
          // Bond from another issuer where parent also holds units -> merge
          {
            _id: bondA,
            corporationId: otherIssuer,
            holders: [
              { corporationId: toId, units: 10, avgCostPerUnit: 1000 },
              { corporationId: fromId, units: 10, avgCostPerUnit: 900 },
            ],
          },
          // Bond issued by parent -> return to publicFloat
          {
            _id: bondSelf,
            corporationId: toId,
            holders: [{ corporationId: fromId, units: 5 }],
          },
        ],
        indexFundPositions: [
          {
            _id: posFromA,
            fundId: fundA,
            holderKind: "corporation",
            corporationId: fromId,
            units: 40,
            legacyUnits: 10,
            avgNavAnchor: 120,
          },
          {
            _id: posToA,
            fundId: fundA,
            holderKind: "corporation",
            corporationId: toId,
            units: 60,
            legacyUnits: 0,
            avgNavAnchor: 100,
          },
          {
            _id: posFromB,
            fundId: fundB,
            holderKind: "corporation",
            corporationId: fromId,
            units: 15,
            legacyUnits: 0,
            avgNavAnchor: 80,
          },
        ],
      });

    const res = await transferCorporationInvestmentHoldings(db, { fromId, toId, now });

    expect(res).toEqual({
      transferredSharePositions: 2,
      releasedSelfShares: 25,
      transferredBondPositions: 1,
      releasedSelfBonds: 5,
      transferredFundPositions: 2,
      transferredImfReceivables: 1,
    });

    // thirdCorpA merged to 200 shares at avg 15
    expect(corpUpdates[0]).toEqual({
      filter: { _id: thirdCorpA },
      update: {
        $set: {
          shareholders: [{ corporationId: toId, shares: 200, avgCostPerShare: 15 }],
          updatedAt: now,
        },
      },
    });
    // thirdCorpB reassigned to toId
    expect(corpUpdates[1]).toEqual({
      filter: { _id: thirdCorpB },
      update: {
        $set: {
          shareholders: [{ corporationId: toId, shares: 50, avgCostPerShare: 30 }],
          updatedAt: now,
        },
      },
    });
    // Self-held shares returned to publicFloat
    expect(corpUpdates[2]).toEqual({
      filter: { _id: toId },
      update: {
        $pull: { shareholders: { corporationId: fromId } },
        $inc: { publicFloat: 25 },
        $set: { updatedAt: now },
      },
    });

    // bondA merged to 20 units at avg 950
    expect(bondUpdates[0]).toEqual({
      filter: { _id: bondA },
      update: {
        $set: {
          holders: [{ corporationId: toId, units: 20, avgCostPerUnit: 950 }],
          updatedAt: now,
        },
      },
    });
    // bondSelf returned to publicFloat
    expect(bondUpdates[1]).toEqual({
      filter: { _id: bondSelf },
      update: {
        $pull: { holders: { corporationId: fromId } },
        $inc: { publicFloat: 5 },
        $set: { updatedAt: now },
      },
    });

    // fundA merged into posToA and posFromA deleted
    expect(fundUpdates[0]).toEqual({
      filter: { _id: posToA },
      update: {
        $set: {
          units: 100,
          legacyUnits: 10,
          avgNavAnchor: 108,
          updatedAt: now,
        },
      },
    });
    expect(fundDeletes).toEqual([{ _id: posFromA }]);
    // fundB reassigned to toId
    expect(fundUpdates[1]).toEqual({
      filter: { _id: posFromB },
      update: {
        $set: {
          corporationId: toId,
          updatedAt: now,
        },
      },
    });

    // IMF receivables reassigned
    expect(corpUpdateManyCalls).toEqual([
      {
        filter: { imfBailoutActive: true, imfBailoutImfCorporationId: fromId },
        update: { $set: { imfBailoutImfCorporationId: toId, updatedAt: now } },
      },
    ]);
  });
});
