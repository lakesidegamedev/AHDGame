import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { resolveOfficeAccess } from "@/lib/governorOffice/access";
import { processByElectionWatcher } from "@/lib/turn/byElections";
import { reconcileLieutenantGovernorOffices, setLieutenantGovernor } from "./lieutenantGovernor";

function world() {
  const w = createTransactionalMemoryDb();
  const governorId = new ObjectId();
  const appointeeId = new ObjectId();
  const seatId = new ObjectId();
  const now = new Date("2000-01-01T00:00:00Z");
  w.memory.seed("electedOfficials", [
    {
      _id: seatId,
      countryId: "US",
      state: "CA",
      officeType: "governor",
      characterId: governorId,
      party: "1",
    },
  ]);
  w.memory.seed("characters", [
    {
      _id: appointeeId,
      name: "Alex",
      countryId: "US",
      homeState: "CA",
      party: "2",
      currentOffice: null,
    },
  ]);
  return {
    ...w,
    governorId,
    appointeeId,
    seatId,
    now,
    args: {
      state: "CA",
      actorId: governorId,
      appointee: { holderId: appointeeId, kind: "character" as const },
      now,
    },
  };
}

describe("lieutenant governors", () => {
  it("lets the elected governor appoint a local resident without giving them office powers yet", async () => {
    const w = world();
    expect(await setLieutenantGovernor(w.db, { ...w.args, actorId: w.appointeeId })).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(await setLieutenantGovernor(w.db, w.args)).toEqual({ ok: true, name: "Alex" });
    expect(await w.db.collection("characters").findOne({ _id: w.appointeeId })).toMatchObject({
      currentOffice: { type: "lieutenantGovernor", state: "CA" },
    });
    expect(await resolveOfficeAccess(w.db, "US", "CA", w.appointeeId)).toMatchObject({
      viewerIsHolder: false,
      canManage: false,
    });
  });

  it("does not appoint a resident whose account is banned", async () => {
    const w = world();
    const userId = new ObjectId();
    w.memory.seed("users", [{ _id: userId, isBanned: true }]);
    await w.db.collection("characters").updateOne({ _id: w.appointeeId }, { $set: { userId } });
    expect(await setLieutenantGovernor(w.db, w.args)).toMatchObject({ ok: false, status: 409 });
    expect(await w.db.collection("electedOfficials").findOne({ _id: w.seatId })).not.toHaveProperty(
      "lieutenantGovernor"
    );
  });

  it("seats an acting governor and still opens exactly one special election", async () => {
    const w = world();
    await setLieutenantGovernor(w.db, w.args);
    await w.db
      .collection("electedOfficials")
      .updateOne({ _id: w.seatId }, { $set: { characterId: null } });

    expect(await processByElectionWatcher(w.db, 100, w.now)).toEqual({ spawned: 1 });
    expect(await resolveOfficeAccess(w.db, "US", "CA", w.appointeeId)).toMatchObject({
      viewerIsHolder: true,
      canManage: true,
    });
    expect(await w.db.collection("electedOfficials").findOne({ _id: w.seatId })).toMatchObject({
      isActing: true,
      characterId: w.appointeeId,
      party: "2",
      actingGovernorPriorParty: "1",
    });
    expect(
      await w.db.collection("elections").findOne({ electionType: "special_governor", state: "CA" })
    ).toMatchObject({
      status: "active",
      primaryEndTurn: 124,
      endTurn: 148,
    });
    expect(await processByElectionWatcher(w.db, 101, w.now)).toEqual({ spawned: 0 });
    expect(await setLieutenantGovernor(w.db, { ...w.args, actorId: w.appointeeId })).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("moves the office title to the new appointee and clears the old one", async () => {
    const w = world();
    const secondId = new ObjectId();
    w.memory.seed("characters", [
      {
        _id: secondId,
        name: "Blair",
        countryId: "US",
        homeState: "CA",
        party: "2",
        currentOffice: null,
      },
    ]);
    await setLieutenantGovernor(w.db, w.args);
    expect(
      await setLieutenantGovernor(w.db, {
        ...w.args,
        appointee: { holderId: secondId, kind: "character" },
      })
    ).toEqual({ ok: true, name: "Blair" });
    expect(await w.db.collection("characters").findOne({ _id: w.appointeeId })).toMatchObject({
      currentOffice: null,
    });
    expect(await w.db.collection("characters").findOne({ _id: secondId })).toMatchObject({
      currentOffice: { type: "lieutenantGovernor", state: "CA" },
    });
    await setLieutenantGovernor(w.db, { ...w.args, appointee: null });
    expect(await w.db.collection("characters").findOne({ _id: secondId })).toMatchObject({
      currentOffice: null,
    });
  });

  it("drops the title when the appointee takes another office and clears orphan titles", async () => {
    const w = world();
    const orphanId = new ObjectId();
    w.memory.seed("characters", [
      {
        _id: orphanId,
        name: "Casey",
        countryId: "US",
        homeState: "CA",
        party: "2",
        currentOffice: { type: "lieutenantGovernor", state: "CA" },
      },
    ]);
    await setLieutenantGovernor(w.db, w.args);
    await w.db
      .collection("characters")
      .updateOne(
        { _id: w.appointeeId },
        { $set: { currentOffice: { type: "stateSenate", state: "CA", seatsHeld: 1 } } }
      );
    expect(await reconcileLieutenantGovernorOffices(w.db, w.now)).toEqual({
      clearedAppointments: 1,
      clearedOffices: 1,
    });
    expect(await w.db.collection("electedOfficials").findOne({ _id: w.seatId })).not.toHaveProperty(
      "lieutenantGovernor"
    );
    expect(await w.db.collection("characters").findOne({ _id: w.appointeeId })).toMatchObject({
      currentOffice: { type: "stateSenate", state: "CA" },
    });
    expect(await w.db.collection("characters").findOne({ _id: orphanId })).toMatchObject({
      currentOffice: null,
    });
  });
});
