import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { appointCorporateOfficer } from "./appointCorporateOfficer";

vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: async () => null,
}));

async function setup() {
  const { db, memory } = createTransactionalMemoryDb();
  const corporationId = new ObjectId();
  const ceoId = new ObjectId();
  const ceoUser = new ObjectId();
  const officerId = new ObjectId();
  const officerUser = new ObjectId();
  memory.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
  memory.seed("corporations", [
    {
      _id: corporationId,
      name: "Operator",
      liquidCapital: 10_000,
      ceoId,
      userId: ceoUser,
      ceoType: "character",
      countryId: "US",
      ceoHistory: [{ holderId: ceoId, ceoType: "character", startTurn: 1 }],
    },
  ]);
  memory.seed("characters", [{ _id: officerId, userId: officerUser, name: "Officer" }]);
  memory.seed("users", [{ _id: officerUser, isBanned: false }]);
  return {
    db,
    memory,
    corporationId,
    ceoId,
    officerId,
    officerUser,
    ceo: { userId: ceoUser.toHexString(), activeCharacterId: ceoId.toHexString() },
    officer: { userId: officerUser.toHexString(), activeCharacterId: officerId.toHexString() },
    corporation: async () => (await corporationsCollection(db).findOne({ _id: corporationId }))!,
  };
}

describe("delegated corporate officers", () => {
  it("limits appointment to the CEO and delegated authority to its own role", async () => {
    const company = await setup();
    const { db, ceo, officer, officerId, corporationId } = company;
    const id = corporationId.toHexString();
    expect(
      (await appointCorporateOfficer(db, id, officer, "finance", officerId.toHexString())).status
    ).toBe(403);
    expect(
      (await appointCorporateOfficer(db, id, ceo, "operations", officerId.toHexString())).status
    ).toBe(200);
    const execute = vi.fn(async () => new Response(null, { status: 204 }));

    const corp = await company.corporation();
    expect((await withCorporateOfficerOrCeo(db, corp, officer, "finance", execute)).status).toBe(
      403
    );
    expect((await withCorporateOfficerOrCeo(db, corp, officer, "operations", execute)).status).toBe(
      204
    );
    expect(
      (
        await withCorporateOfficerOrCeo(
          db,
          corp,
          { ...officer, activeCharacterId: new ObjectId().toHexString() },
          "operations",
          execute
        )
      ).status
    ).toBe(403);
    expect(execute).toHaveBeenCalledOnce();
    expect((await company.corporation()).corporateOfficerRevision).toBe(1);
  });

  it("revalidates revocation and loses the mandate when a new CEO tenure starts", async () => {
    const company = await setup();
    const { db, ceo, ceoId, officer, officerId, corporationId } = company;
    const id = corporationId.toHexString();
    const execute = vi.fn(async () => new Response(null, { status: 204 }));
    await appointCorporateOfficer(db, id, ceo, "finance", officerId.toHexString());
    const stale = await company.corporation();
    await appointCorporateOfficer(db, id, ceo, "finance", null);
    expect((await withCorporateOfficerOrCeo(db, stale, officer, "finance", execute)).status).toBe(
      403
    );

    await appointCorporateOfficer(db, id, ceo, "finance", officerId.toHexString());
    await corporationsCollection(db).updateOne(
      { _id: corporationId },
      { $push: { ceoHistory: { holderId: ceoId, ceoType: "character", startTurn: 10 } } }
    );
    expect(
      (
        await withCorporateOfficerOrCeo(
          db,
          await company.corporation(),
          officer,
          "finance",
          execute
        )
      ).status
    ).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  });

  it("lets an officer also run another corporation as its CEO", async () => {
    const company = await setup();
    const { db, memory, ceo, officer, officerId, officerUser, corporationId } = company;
    const otherCorpId = new ObjectId();
    memory.seed("corporations", [
      {
        _id: otherCorpId,
        name: "Other Operator",
        liquidCapital: 10_000,
        ceoId: officerId,
        userId: officerUser,
        ceoType: "character",
        countryId: "US",
        ceoHistory: [{ holderId: officerId, ceoType: "character", startTurn: 1 }],
      },
    ]);

    const id = corporationId.toHexString();
    expect(
      (await appointCorporateOfficer(db, id, ceo, "finance", officerId.toHexString())).status
    ).toBe(200);
    const execute = vi.fn(async () => new Response(null, { status: 204 }));
    expect(
      (
        await withCorporateOfficerOrCeo(
          db,
          await company.corporation(),
          officer,
          "finance",
          execute
        )
      ).status
    ).toBe(204);
    const other = await corporationsCollection(db).findOne({ _id: otherCorpId });
    expect(other?.ceoId?.toString()).toBe(officerId.toHexString());
  });
});
