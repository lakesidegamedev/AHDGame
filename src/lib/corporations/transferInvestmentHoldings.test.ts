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
  const corpBulkCalls: unknown[][] = [];
  const corpUpdateManyCalls: { filter: unknown; update: unknown }[] = [];
  const bondBulkCalls: unknown[][] = [];
  const fundBulkCalls: unknown[][] = [];

  const collections: Record<string, unknown> = {
    corporations: {
      find: vi.fn(() => ({
        toArray: vi.fn().mockResolvedValue(corporations),
      })),
      bulkWrite: vi.fn(async (ops: unknown[]) => {
        corpBulkCalls.push(ops);
        return { modifiedCount: ops.length };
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
      bulkWrite: vi.fn(async (ops: unknown[]) => {
        bondBulkCalls.push(ops);
        return { modifiedCount: ops.length };
      }),
    },
    indexFundPositions: {
      find: vi.fn((filter: { corporationId?: ObjectId; fundId?: { $in: ObjectId[] } }) => ({
        toArray: vi.fn().mockResolvedValue(
          indexFundPositions.filter((p) => {
            if (
              filter?.corporationId &&
              !(p.corporationId as ObjectId).equals(filter.corporationId)
            )
              return false;
            if (
              filter?.fundId?.$in &&
              !filter.fundId.$in.some((fid) => fid.equals(p.fundId as ObjectId))
            )
              return false;
            return (p.units as number) > 0;
          })
        ),
      })),
      bulkWrite: vi.fn(async (ops: unknown[]) => {
        fundBulkCalls.push(ops);
        return { modifiedCount: ops.length };
      }),
    },
  };

  return {
    db: {
      collection: (name: string) => collections[name],
    } as unknown as Db,
    corpBulkCalls,
    corpUpdateManyCalls,
    bondBulkCalls,
    fundBulkCalls,
  };
}

describe("transferCorporationInvestmentHoldings", () => {
  it("transfers shares, bonds, index funds, and IMF receivables in batched writes", async () => {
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

    const { db, corpBulkCalls, corpUpdateManyCalls, bondBulkCalls, fundBulkCalls } = makeMockDb({
      corporations: [
        // Third corp where parent already holds shares -> merge
        {
          _id: thirdCorpA,
          shareholders: [
            { corporationId: toId, shares: 100, avgCostPerShare: 10 },
            { corporationId: fromId, shares: 100, avgCostPerShare: 20 },
          ],
        },
        // Third corp where only subsidiary held shares -> reassign (and drop superShares)
        {
          _id: thirdCorpB,
          shareholders: [
            { corporationId: fromId, shares: 50, avgCostPerShare: 30, superShares: 10 },
          ],
        },
        // Public survivor itself -> return self-held shares to publicFloat
        {
          _id: toId,
          isPrivate: false,
          totalShares: 1000,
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

    expect(corpBulkCalls).toHaveLength(1);
    expect(corpBulkCalls[0]).toEqual([
      {
        updateOne: {
          filter: { _id: thirdCorpA },
          update: {
            $set: {
              shareholders: [{ corporationId: toId, shares: 200, avgCostPerShare: 15 }],
              updatedAt: now,
            },
          },
        },
      },
      {
        updateOne: {
          filter: { _id: thirdCorpB },
          update: {
            $set: {
              shareholders: [{ corporationId: toId, shares: 50, avgCostPerShare: 30 }],
              updatedAt: now,
            },
          },
        },
      },
      {
        updateOne: {
          filter: { _id: toId },
          update: {
            $pull: { shareholders: { corporationId: fromId } },
            $inc: { publicFloat: 25 },
            $set: { updatedAt: now },
          },
        },
      },
    ]);

    expect(bondBulkCalls).toHaveLength(1);
    expect(bondBulkCalls[0]).toEqual([
      {
        updateOne: {
          filter: { _id: bondA },
          update: {
            $set: {
              holders: [{ corporationId: toId, units: 20, avgCostPerUnit: 950 }],
              updatedAt: now,
            },
          },
        },
      },
      {
        updateOne: {
          filter: { _id: bondSelf },
          update: {
            $pull: { holders: { corporationId: fromId } },
            $inc: { publicFloat: 5 },
            $set: { updatedAt: now },
          },
        },
      },
    ]);

    expect(fundBulkCalls).toHaveLength(1);
    expect(fundBulkCalls[0]).toEqual([
      {
        updateOne: {
          filter: { _id: posToA },
          update: {
            $set: {
              units: 100,
              legacyUnits: 10,
              avgNavAnchor: 108,
              updatedAt: now,
            },
          },
        },
      },
      {
        deleteOne: {
          filter: { _id: posFromA },
        },
      },
      {
        updateOne: {
          filter: { _id: posFromB },
          update: {
            $set: {
              corporationId: toId,
              updatedAt: now,
            },
          },
        },
      },
    ]);

    expect(corpUpdateManyCalls).toEqual([
      {
        filter: { imfBailoutActive: true, imfBailoutImfCorporationId: fromId },
        update: { $set: { imfBailoutImfCorporationId: toId, updatedAt: now } },
      },
    ]);
  });

  it("retires self-held shares from totalShares when surviving corporation is private", async () => {
    const fromId = new ObjectId();
    const toId = new ObjectId();
    const now = new Date("2026-12-05T15:00:00Z");

    const { db, corpBulkCalls } = makeMockDb({
      corporations: [
        {
          _id: toId,
          isPrivate: true,
          totalShares: 1000,
          publicFloat: 0,
          shareholders: [{ corporationId: fromId, shares: 40 }],
        },
      ],
    });

    const res = await transferCorporationInvestmentHoldings(db, { fromId, toId, now });

    expect(res.releasedSelfShares).toBe(40);
    expect(corpBulkCalls).toHaveLength(1);
    expect(corpBulkCalls[0]).toEqual([
      {
        updateOne: {
          filter: { _id: toId },
          update: {
            $pull: { shareholders: { corporationId: fromId } },
            $inc: { totalShares: -40 },
            $set: { updatedAt: now },
          },
        },
      },
    ]);
  });
});
