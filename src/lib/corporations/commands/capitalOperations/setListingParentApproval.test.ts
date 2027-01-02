import { describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { setListingParentApproval } from "./setListingParentApproval";

function setup() {
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
  const findOne = vi.fn();
  const db = {
    collection: vi.fn().mockReturnValue({ updateOne, findOne }),
  } as unknown as Db;
  const parentId = new ObjectId();
  const parentUserId = new ObjectId();
  const parentCeoId = new ObjectId();
  const subCeoId = new ObjectId();
  const sub = {
    _id: new ObjectId(),
    name: "Coyote Automation",
    isPrivate: true,
    ceoId: subCeoId,
    shareholders: [{ corporationId: parentId, shares: 10_000_000 }],
    totalShares: 10_000_000,
  };
  const parentDoc = {
    _id: parentId,
    name: "Gangrel Global",
    userId: parentUserId,
    ceoId: parentCeoId,
    ceoType: "character",
    ceoVacant: false,
  };
  return { db, updateOne, findOne, parentId, parentUserId, parentCeoId, sub, parentDoc };
}

describe("setListingParentApproval", () => {
  it("lets the parent CEO approve a listing", async () => {
    const { db, updateOne, findOne, parentId, parentUserId, parentCeoId, sub, parentDoc } = setup();
    findOne.mockResolvedValue(parentDoc);
    const result = await setListingParentApproval({
      db,
      sub: sub as never,
      callerUserId: parentUserId,
      callerCharacterId: parentCeoId.toString(),
      approved: true,
      turn: 1_005,
      now: new Date("2027-01-02T00:00:00Z"),
    });
    expect(result).toEqual({ ok: true, approved: true });
    const [filter, update] = updateOne.mock.calls[0];
    expect(filter).toEqual({ _id: sub._id });
    expect(update.$set.listingParentApproval).toEqual({
      parentCorporationId: parentId,
      approvedByUserId: parentUserId,
      approvedByCharacterId: parentCeoId,
      approvedAtTurn: 1_005,
    });
  });

  it("rejects a sibling character on the parent CEO's account", async () => {
    const { db, updateOne, findOne, parentUserId, sub, parentDoc } = setup();
    findOne.mockResolvedValue(parentDoc);
    const result = await setListingParentApproval({
      db,
      sub: sub as never,
      callerUserId: parentUserId,
      callerCharacterId: new ObjectId().toString(),
      approved: true,
      turn: 1_005,
      now: new Date(),
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("rejects another player", async () => {
    const { db, updateOne, findOne, sub, parentDoc } = setup();
    findOne.mockResolvedValue(parentDoc);
    const result = await setListingParentApproval({
      db,
      sub: sub as never,
      callerUserId: new ObjectId(),
      callerCharacterId: new ObjectId().toString(),
      approved: true,
      turn: 1_005,
      now: new Date(),
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("withdraws approval", async () => {
    const { db, updateOne, findOne, parentUserId, parentCeoId, sub, parentDoc } = setup();
    findOne.mockResolvedValue(parentDoc);
    const result = await setListingParentApproval({
      db,
      sub: sub as never,
      callerUserId: parentUserId,
      callerCharacterId: parentCeoId.toString(),
      approved: false,
      turn: 1_006,
      now: new Date(),
    });
    expect(result).toEqual({ ok: true, approved: false });
    expect(updateOne.mock.calls[0][1].$unset).toEqual({ listingParentApproval: "" });
  });

  it("rejects when another non-CEO holder exists beside the parent", async () => {
    const { db, updateOne, findOne, parentUserId, parentCeoId, sub, parentDoc } = setup();
    sub.shareholders.push({ characterId: new ObjectId(), shares: 50 } as never);
    findOne.mockResolvedValue(parentDoc);
    const result = await setListingParentApproval({
      db,
      sub: sub as never,
      callerUserId: parentUserId,
      callerCharacterId: parentCeoId.toString(),
      approved: true,
      turn: 1_005,
      now: new Date(),
    });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(updateOne).not.toHaveBeenCalled();
  });
});
