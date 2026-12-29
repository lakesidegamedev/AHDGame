import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { fileArticlesOfImpeachment } from "./fileArticles";
import { processImpeachmentLifecycle } from "@/lib/turn/impeachmentLifecycle";

vi.mock("@/lib/gameState", () => ({
  getGameState: async () => ({ currentTurn: 100 }),
  getGameStateCore: async () => ({ currentTurn: 100 }),
}));
vi.mock("@/lib/impeachment/autoVoteNpps", () => ({
  autoVoteNppsForImpeachmentStage: async (
    _db: unknown,
    imp: { senateVotes: object; houseVotes: object; stage: string }
  ) => (imp.stage === "house" ? imp.houseVotes : imp.senateVotes),
}));

function fixture() {
  const f = createTransactionalMemoryDb();
  const filer = new ObjectId(),
    vp = new ObjectId(),
    minister = new ObjectId(),
    member = new ObjectId(),
    senator = new ObjectId();
  f.memory.seed("characters", [
    { _id: filer, name: "Representative", countryId: "US" },
    { _id: vp, name: "Vice President", countryId: "US", currentOffice: { type: "vicePresident" } },
    {
      _id: minister,
      name: "Secretary",
      countryId: "US",
      currentOffice: { type: "house", state: "CA", seatsHeld: 1 },
    },
    { _id: senator, name: "Senator", countryId: "US" },
  ]);
  f.memory.seed("electedOfficials", [
    { _id: new ObjectId(), countryId: "US", officeType: "house", characterId: filer },
    { _id: new ObjectId(), countryId: "US", officeType: "house", characterId: minister },
    { _id: new ObjectId(), countryId: "US", officeType: "vicePresident", characterId: vp },
    { _id: new ObjectId(), countryId: "US", officeType: "senate", characterId: senator },
  ]);
  f.memory.seed("cabinetMembers", [
    { _id: member, countryId: "US", positionId: "secretary_of_state", characterId: minister },
  ]);
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 100 }]);
  return {
    ...f,
    filer: { _id: filer, name: "Representative", countryId: "US" as const, party: "1" },
    vp,
    minister,
    member,
    senator,
  };
}

describe("US impeachment of vice president and confirmed cabinet", () => {
  it("files independent targets, rejects duplicate concurrent filing, and excludes acting and non-US offices", async () => {
    const w = fixture();
    const vpFile = () =>
      fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
        office: "vicePresident",
        targetCharacterId: w.vp,
      });
    const outcomes = await Promise.allSettled([vpFile(), vpFile()]);
    expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(
      fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
        office: "cabinet",
        targetCharacterId: w.minister,
        targetCabinetMemberId: w.member,
      })
    ).resolves.toHaveProperty("impeachmentId");
    expect(await w.db.collection("impeachments").countDocuments({})).toBe(2);
    await w.db
      .collection("cabinetMembers")
      .updateOne({ _id: w.member }, { $set: { acting: true } });
    await expect(
      fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
        office: "cabinet",
        targetCharacterId: w.minister,
        targetCabinetMemberId: w.member,
      })
    ).rejects.toThrow();
    await expect(
      fileArticlesOfImpeachment(w.db, "BR", w.filer, true, {
        office: "vicePresident",
        targetCharacterId: w.vp,
      })
    ).rejects.toThrow();
  });
  it("advances a cabinet case from the House to the Senate", async () => {
    const w = fixture();
    const result = await fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
      office: "cabinet",
      targetCharacterId: w.minister,
      targetCabinetMemberId: w.member,
    });
    const id = new ObjectId(result.impeachmentId);
    await w.db.collection("impeachments").updateOne(
      { _id: id },
      {
        $set: {
          houseVotingEndsOnTurn: 100,
          houseVotes: { [w.filer._id.toString()]: "aye", [w.minister.toString()]: "aye" },
        },
      }
    );
    await processImpeachmentLifecycle(w.db, 100, new Date());
    expect(await w.db.collection("impeachments").findOne({ _id: id })).toMatchObject({
      stage: "senate",
    });
    expect(await w.db.collection("cabinetMembers").findOne({ _id: w.member })).not.toBeNull();
  });
  it("convicts both targets once and preserves the secretary's other office", async () => {
    const w = fixture();
    for (const [office, characterId, cabinetId] of [
      ["vicePresident", w.vp, undefined],
      ["cabinet", w.minister, w.member],
    ] as const) {
      await fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
        office,
        targetCharacterId: characterId,
        targetCabinetMemberId: cabinetId,
      });
    }
    await w.db.collection("impeachments").updateMany(
      {},
      {
        $set: {
          stage: "senate",
          senateVotingEndsOnTurn: 100,
          senateVotes: { [w.senator.toString()]: "aye" },
        },
      }
    );
    expect(await processImpeachmentLifecycle(w.db, 100, new Date())).toEqual({ resolved: 2 });
    expect(await processImpeachmentLifecycle(w.db, 100, new Date())).toEqual({ resolved: 0 });
    expect(await w.db.collection("cabinetMembers").findOne({ _id: w.member })).toBeNull();
    expect(await w.db.collection("characters").findOne({ _id: w.minister })).toMatchObject({
      currentOffice: { type: "house", state: "CA" },
    });
    expect(
      await w.db.collection("electedOfficials").findOne({ officeType: "vicePresident" })
    ).toMatchObject({ characterId: null });
  });
  it("rolls back conviction if cabinet removal fails and safely retries", async () => {
    const w = fixture();
    const result = await fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
      office: "cabinet",
      targetCharacterId: w.minister,
      targetCabinetMemberId: w.member,
    });
    const id = new ObjectId(result.impeachmentId);
    await w.db.collection("impeachments").updateOne(
      { _id: id },
      {
        $set: {
          stage: "senate",
          senateVotingEndsOnTurn: 100,
          senateVotes: { [w.senator.toString()]: "aye" },
        },
      }
    );
    const broken = withInjectedCrash(w.memory, {
      collection: "cabinetMembers",
      op: "deleteOne",
      onCall: 1,
      afterWrite: true,
    }).db;
    await expect(processImpeachmentLifecycle(broken, 100, new Date())).rejects.toThrow();
    expect(await w.db.collection("impeachments").findOne({ _id: id })).toMatchObject({
      stage: "senate",
    });
    expect(await w.db.collection("cabinetMembers").findOne({ _id: w.member })).not.toBeNull();
    expect(await processImpeachmentLifecycle(w.db, 100, new Date())).toEqual({ resolved: 1 });
  });
  it("keeps NPP and player identities isolated and removes only a confirmed NPP", async () => {
    const w = fixture();
    const nppId = w.minister;
    const nppMember = new ObjectId();
    const confirmedAt = new Date("2026-01-01T00:00:00Z");
    w.memory.seed("cabinetNominations", [
      {
        _id: new ObjectId(),
        countryId: "US",
        positionId: "secretary_of_energy",
        status: "confirmed",
        nomineeMode: "npp",
        nomineeNppId: nppId,
        confirmedAt,
      },
    ]);
    w.memory.seed("npps", [
      {
        _id: nppId,
        name: "NPP Secretary",
        party: "2",
        currentOffice: { type: "usCabinet", positionId: "secretary_of_energy" },
      },
    ]);
    await w.db.collection("cabinetMembers").insertOne({
      _id: nppMember,
      countryId: "US",
      positionId: "secretary_of_energy",
      characterId: null,
      isNPP: true,
      nppId,
      confirmedAt,
    });
    const npc = () =>
      fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
        office: "cabinet",
        targetNppId: nppId,
        targetCabinetMemberId: nppMember,
      });
    const [a, b] = await Promise.allSettled([npc(), npc()]);
    expect([a, b].filter((x) => x.status === "fulfilled")).toHaveLength(1);
    await expect(
      fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
        office: "cabinet",
        targetCharacterId: w.minister,
        targetCabinetMemberId: w.member,
      })
    ).resolves.toHaveProperty("impeachmentId");
    const caseDoc = await w.db.collection("impeachments").findOne({ targetNppId: nppId });
    expect(caseDoc).toMatchObject({ targetCabinetHolder: { kind: "npp", id: nppId } });
    await w.db.collection("impeachments").updateOne(
      { _id: caseDoc!._id },
      {
        $set: {
          stage: "senate",
          senateVotingEndsOnTurn: 100,
          senateVotes: { [w.senator.toString()]: "aye" },
        },
      }
    );
    expect(await processImpeachmentLifecycle(w.db, 100, new Date())).toEqual({ resolved: 1 });
    expect(await w.db.collection("cabinetMembers").findOne({ _id: nppMember })).toBeNull();
    expect(await w.db.collection("cabinetMembers").findOne({ _id: w.member })).not.toBeNull();
    expect(await w.db.collection("npps").findOne({ _id: nppId })).toMatchObject({
      currentOffice: null,
    });
    await w.db.collection("cabinetMembers").insertOne({
      _id: nppMember,
      countryId: "US",
      positionId: "secretary_of_energy",
      characterId: null,
      isNPP: true,
      nppId,
      confirmedAt,
    });
    await expect(npc()).rejects.toThrow(/Cannot file another impeachment/);
  });
  it("cancels an NPP case after the seat passes to a player", async () => {
    const w = fixture();
    const nppId = new ObjectId();
    const confirmedAt = new Date("2026-01-02T00:00:00Z");
    w.memory.seed("npps", [{ _id: nppId, name: "NPP Secretary" }]);
    w.memory.seed("cabinetNominations", [
      {
        _id: new ObjectId(),
        countryId: "US",
        positionId: "secretary_of_state",
        status: "confirmed",
        nomineeMode: "npp",
        nomineeNppId: nppId,
        confirmedAt,
      },
    ]);
    await w.db
      .collection("cabinetMembers")
      .updateOne(
        { _id: w.member },
        { $set: { characterId: null, isNPP: true, nppId, confirmedAt } }
      );
    const result = await fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
      office: "cabinet",
      targetNppId: nppId,
      targetCabinetMemberId: w.member,
    });
    await w.db
      .collection("cabinetMembers")
      .updateOne(
        { _id: w.member },
        { $set: { characterId: w.minister, isNPP: false }, $unset: { nppId: "" } }
      );
    await processImpeachmentLifecycle(w.db, 101, new Date());
    expect(
      await w.db.collection("impeachments").findOne({ _id: new ObjectId(result.impeachmentId) })
    ).toMatchObject({ stage: "cancelled" });
    expect(await w.db.collection("cabinetMembers").findOne({ _id: w.member })).toMatchObject({
      characterId: w.minister,
    });
  });
  it("rejects an NPP caretaker without a matching Senate confirmation", async () => {
    const w = fixture();
    const nppId = new ObjectId();
    w.memory.seed("npps", [{ _id: nppId, name: "Caretaker" }]);
    await w.db
      .collection("cabinetMembers")
      .updateOne(
        { _id: w.member },
        { $set: { characterId: null, isNPP: true, nppId, confirmedAt: new Date() } }
      );
    await expect(
      fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
        office: "cabinet",
        targetNppId: nppId,
        targetCabinetMemberId: w.member,
      })
    ).rejects.toThrow(/no matching Senate confirmation/);
  });
  it("does not revive a case if the same person is reappointed", async () => {
    const w = fixture();
    await w.db
      .collection("cabinetMembers")
      .updateOne({ _id: w.member }, { $set: { confirmedAt: new Date("2026-01-01T00:00:00Z") } });
    const result = await fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
      office: "cabinet",
      targetCharacterId: w.minister,
      targetCabinetMemberId: w.member,
    });
    await w.db
      .collection("cabinetMembers")
      .updateOne({ _id: w.member }, { $set: { confirmedAt: new Date("2026-01-02T00:00:00Z") } });
    await processImpeachmentLifecycle(w.db, 101, new Date());
    expect(
      await w.db.collection("impeachments").findOne({ _id: new ObjectId(result.impeachmentId) })
    ).toMatchObject({ stage: "cancelled" });
  });
  it("cancels a case when the appointment holder has changed", async () => {
    const w = fixture();
    const result = await fileArticlesOfImpeachment(w.db, "US", w.filer, false, {
      office: "cabinet",
      targetCharacterId: w.minister,
      targetCabinetMemberId: w.member,
    });
    const replacement = new ObjectId();
    await w.db
      .collection("cabinetMembers")
      .updateOne({ _id: w.member }, { $set: { characterId: replacement } });
    await processImpeachmentLifecycle(w.db, 101, new Date());
    expect(
      await w.db.collection("impeachments").findOne({ _id: new ObjectId(result.impeachmentId) })
    ).toMatchObject({ stage: "cancelled" });
    expect(await w.db.collection("cabinetMembers").findOne({ _id: w.member })).toMatchObject({
      characterId: replacement,
    });
  });
});
