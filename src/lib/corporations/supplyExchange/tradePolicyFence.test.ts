import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { fenceNewSupplyAgreement } from "./tradePolicyFence";

vi.mock("@/lib/db/sessionDb", () => ({ boundSession: () => ({}) }));

let db: MockDb;
beforeEach(() => {
  db = createMockDb();
  db.collection("corporations").updateOne.mockResolvedValue({ matchedCount: 1 });
});

describe("supply signing policy fence", () => {
  it("locks both companies in a stable order and checks both restrictions", async () => {
    const a = new ObjectId("000000000000000000000001");
    const b = new ObjectId("000000000000000000000002");
    expect(await fenceNewSupplyAgreement(db as unknown as Db, b, a)).toBe(true);
    expect(db.collection("corporations").updateOne).toHaveBeenNthCalledWith(
      1,
      { _id: a, blockedTradeCorporationIds: { $ne: b.toHexString() } },
      { $inc: { tradePolicyRevision: 1 } }
    );
    expect(db.collection("corporations").updateOne).toHaveBeenNthCalledWith(
      2,
      { _id: b, blockedTradeCorporationIds: { $ne: a.toHexString() } },
      { $inc: { tradePolicyRevision: 1 } }
    );
  });

  it("rejects a pair when either company is blocked or missing", async () => {
    db.collection("corporations")
      .updateOne.mockResolvedValueOnce({ matchedCount: 1 })
      .mockResolvedValueOnce({ matchedCount: 0 });
    expect(await fenceNewSupplyAgreement(db as unknown as Db, new ObjectId(), new ObjectId())).toBe(
      false
    );
  });
});
