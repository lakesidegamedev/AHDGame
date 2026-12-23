import { describe, expect, it, vi } from "vitest";
import type { Collection, DeleteResult, UpdateResult } from "mongodb";
import type { SupplyAgreement } from "@/lib/db/types/supplyAgreement";
import type { SupplyListing } from "@/lib/db/types/supplyListing";
import { migrateStateScopedSupplyAgreements } from "./migrateStateScopedSupplyAgreements";

function result(modifiedCount: number): UpdateResult {
  return {
    acknowledged: true,
    matchedCount: modifiedCount,
    modifiedCount,
    upsertedCount: 0,
    upsertedId: null,
  };
}

function deleted(deletedCount: number): DeleteResult {
  return { acknowledged: true, deletedCount };
}

describe("migrateStateScopedSupplyAgreements", () => {
  it("converts live state-scoped contracts to corporation-wide and strips stale listing states", async () => {
    const agreementsUpdate = vi
      .fn()
      .mockResolvedValueOnce(result(4))
      .mockResolvedValueOnce(result(1));
    const listingsDelete = vi.fn().mockResolvedValueOnce(deleted(3));
    const listingsUpdate = vi.fn().mockResolvedValueOnce(result(2));
    const now = new Date("2026-08-24T00:00:00.000Z");

    const migrated = await migrateStateScopedSupplyAgreements({
      agreements: { updateMany: agreementsUpdate } as unknown as Collection<SupplyAgreement>,
      listings: {
        deleteMany: listingsDelete,
        updateMany: listingsUpdate,
      } as unknown as Collection<SupplyListing>,
      turn: 14,
      now,
    });

    expect(agreementsUpdate).toHaveBeenNthCalledWith(
      1,
      { status: { $in: ["pending", "active", "cancelling"] }, stateId: { $exists: true } },
      { $unset: { stateId: "" }, $set: { updatedAt: now } }
    );
    expect(listingsDelete).toHaveBeenCalledWith({ aiListed: true, stateId: { $exists: true } });
    expect(listingsUpdate).toHaveBeenCalledWith(
      { stateId: { $exists: true } },
      { $unset: { stateId: "" }, $set: { updatedAt: now } }
    );
    expect(agreementsUpdate).toHaveBeenNthCalledWith(
      2,
      { status: "cancelling", cancelEffectiveTurn: { $lte: 14 } },
      { $set: { status: "cancelled", updatedAt: now } }
    );
    expect(migrated).toEqual({ converted: 4, listingsConverted: 5, noticeExpired: 1 });
  });

  it("converts agreements when no listings collection is supplied", async () => {
    const agreementsUpdate = vi
      .fn()
      .mockResolvedValueOnce(result(2))
      .mockResolvedValueOnce(result(0));
    const migrated = await migrateStateScopedSupplyAgreements({
      agreements: { updateMany: agreementsUpdate } as unknown as Collection<SupplyAgreement>,
      turn: 14,
      now: new Date("2026-08-24T00:00:00.000Z"),
    });
    expect(migrated).toEqual({ converted: 2, listingsConverted: 0, noticeExpired: 0 });
  });
});
