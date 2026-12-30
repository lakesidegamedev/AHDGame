vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

vi.mock("@/lib/turn/parliamentaryGovernment", () => ({
  ensureParliamentaryGovernmentFormation: vi.fn(),
  unformGovernmentAndVacatePM: vi.fn(),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Db, ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { evacuateRegionPolitics } from "./evacuateRegionPolitics";

function cursorOf<T>(docs: T[]) {
  const c = {
    sort: vi.fn(() => c),
    limit: vi.fn(() => c),
    project: vi.fn(() => c),
    toArray: vi.fn().mockResolvedValue(docs),
  };
  return c;
}
const NPP1 = new ObjectId();
const NPP2 = new ObjectId();
const PLAYER = new ObjectId();
const ELECTION = new ObjectId();

describe("evacuateRegionPolitics", () => {
  it("returns dissolved regional organisation cash to its parent once", async () => {
    const memory = createInMemoryDb();
    const party = new ObjectId();
    memory.seed("politicalParties", [
      { _id: party, countryId: "UK", sequentialId: 10, treasury: 500 },
    ]);
    memory.seed("statePartyOrg", [
      { _id: "UK_NIR_10", countryId: "UK", stateId: "NIR", partyId: "10", treasury: 125 },
    ]);
    const args = {
      regionId: "NIR",
      fromCountryId: "UK" as const,
      toCountryId: "IE" as const,
      relocateToRegionId: "LON",
    };
    await evacuateRegionPolitics(memory as unknown as Db, args);
    await evacuateRegionPolitics(memory as unknown as Db, args);
    expect(memory.collection("politicalParties").docs[0].treasury).toBe(625);
    expect(memory.collection("statePartyOrg").docs).toHaveLength(0);
  });
  let db: MockDb;
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("npps").find.mockReturnValue(cursorOf([{ _id: NPP1 }, { _id: NPP2 }]));
    db.collection("characters").find.mockReturnValue(cursorOf([{ _id: PLAYER }]));
    db.collection("corporations").updateMany.mockResolvedValue({ modifiedCount: 1 });
    db.collection("characters").updateMany.mockResolvedValue({ modifiedCount: 1 });
    db.collection("electedOfficials").deleteMany.mockResolvedValue({ deletedCount: 11 });
    db.collection("seats").deleteMany.mockResolvedValue({ deletedCount: 9 });
    db.collection("elections").find.mockReturnValue(cursorOf([{ _id: ELECTION }]));
    db.collection("elections").deleteMany.mockResolvedValue({ deletedCount: 3 });
  });

  const run = () =>
    evacuateRegionPolitics(db as unknown as Db, {
      regionId: "NIR",
      fromCountryId: "UK",
      toCountryId: "IE",
      relocateToRegionId: "LON",
    });

  it("relocates NIR NPPs to London (staying UK) and drops their office", async () => {
    await run();
    const call = db.collectionMocks["npps"].updateMany.mock.calls[0];
    expect(call[0]).toEqual({ _id: { $in: [NPP1, NPP2] } });
    expect(call[1].$set.homeState).toBe("LON");
    expect(call[1].$set.currentOffice).toBeNull();
  });

  it("a corporation an evacuated NPP CEOs follows them to London (stays UK), for free", async () => {
    await run();
    const corpCall = db.collectionMocks["corporations"].updateMany.mock.calls.find(
      (c) => c[0].ceoType === "npp"
    );
    expect(corpCall?.[0]).toEqual({ ceoType: "npp", ceoId: { $in: [NPP1, NPP2] } });
    expect(corpCall?.[1].$set.headquartersState).toBe("LON");
    expect(corpCall?.[1].$set.countryId).toBe("UK");
  });

  it("sets resident players to Independent and clears their office fields", async () => {
    await run();
    expect(db.collectionMocks["characters"].find).toHaveBeenCalledWith({
      homeState: "NIR",
      userId: { $ne: null },
    });
    const upd = db.collectionMocks["characters"].updateMany.mock.calls[0];
    expect(upd[0]).toEqual({ _id: { $in: [PLAYER] } });
    expect(upd[1].$set.party).toBe("independent");
    expect(upd[1].$unset).toHaveProperty("currentOffice");
  });

  it("vacates a departing player from source-country offices (cabinet + head-of-gov)", async () => {
    await run();
    const filter = { countryId: "UK", characterId: { $in: [PLAYER] } };
    expect(db.collectionMocks["cabinetMembers"].deleteMany).toHaveBeenCalledWith(filter);
    expect(db.collectionMocks["governmentFormations"].findOne).toHaveBeenCalledWith({
      _id: "UK",
      pmCharacterId: { $in: [PLAYER] },
    });
  });

  it("deletes the region's party orgs, officeholders, and seats", async () => {
    await run();
    expect(db.collectionMocks["statePartyOrg"].deleteMany).toHaveBeenCalledWith({ stateId: "NIR" });
    expect(db.collectionMocks["partyBudget"].deleteMany).toHaveBeenCalledWith({ stateId: "NIR" });
    expect(db.collectionMocks["electedOfficials"].deleteMany).toHaveBeenCalledWith({
      countryId: "UK",
      state: "NIR",
    });
    expect(db.collectionMocks["seats"].deleteMany).toHaveBeenCalledWith({
      countryId: "UK",
      state: "NIR",
    });
  });

  it("flips any remaining region-HQ'd corporations to the target country", async () => {
    await run();
    const toTarget = db.collectionMocks["corporations"].updateMany.mock.calls.find(
      (c) => c[0].headquartersState === "NIR"
    );
    expect(toTarget?.[1].$set.countryId).toBe("IE");
  });

  it("dissolves the region's active source-country races + their candidates", async () => {
    await run();
    const findCall = db.collectionMocks["elections"].find.mock.calls[0];
    expect(findCall[0]).toEqual({
      countryId: "UK",
      state: "NIR",
      status: { $in: ["active", "upcoming", "completed"] },
    });
    expect(db.collectionMocks["electionCandidates"].deleteMany).toHaveBeenCalledWith({
      electionId: { $in: [ELECTION] },
    });
    expect(db.collectionMocks["elections"].deleteMany).toHaveBeenCalledWith({
      _id: { $in: [ELECTION] },
    });
  });

  it("reports the action counts", async () => {
    const res = await run();
    expect(res.nppsRelocated).toBe(2);
    expect(res.playersToIndependent).toBe(1);
    expect(res.officialsDissolved).toBe(11);
    expect(res.seatsDissolved).toBe(9);
    expect(res.electionsDissolved).toBe(3);
  });
});

describe("evacuateRegionPolitics when the source country is dissolving", () => {
  let db: MockDb;
  const DEPUTY = new ObjectId();
  const CHAIRMAN = new ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("npps").find.mockReturnValue(cursorOf([{ _id: NPP1 }]));
    db.collection("characters").find.mockReturnValue(cursorOf([{ _id: PLAYER }]));
    db.collection("corporations").updateMany.mockResolvedValue({ modifiedCount: 0 });
    db.collection("characters").updateMany.mockResolvedValue({ modifiedCount: 1 });
    db.collection("electedOfficials").find.mockReturnValue(
      cursorOf([
        { _id: DEPUTY, officeType: "volkskammerDeputy", state: "SN", party: "7", seatsHeld: 60 },
        { _id: CHAIRMAN, officeType: "chairmanOfStateCouncil", state: "SN", party: "7" },
      ])
    );
    db.collection("electedOfficials").updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collection("electedOfficials").deleteMany.mockResolvedValue({ deletedCount: 0 });
    db.collection("elections").find.mockReturnValue(cursorOf([]));
    db.collection("seats").findOne.mockResolvedValue(null);
  });

  const run = () =>
    evacuateRegionPolitics(db as unknown as Db, {
      regionId: "SN",
      fromCountryId: "DD",
      toCountryId: "DE",
      relocateToRegionId: null,
    });

  it("does not force resident players to independent", async () => {
    await run();
    const upd = db.collectionMocks["characters"].updateMany.mock.calls[0];
    expect(upd?.[1].$set?.party).toBeUndefined();
  });

  it("does not delete the departing players' offices", async () => {
    await run();
    // Only the retired chairman office (no counterpart in DE) is deleted by _id; DEPUTY is kept.
    const calls = db.collectionMocks["electedOfficials"].deleteMany.mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toEqual({ _id: { $in: [CHAIRMAN] } });
  });

  it("leaves the cabinet alone, because position ids do not survive a border", async () => {
    await run();
    // East Germany seats a `minister_of_defence`; Germany a `defense_minister`.
    // The cabinet is retired at country level by `retireNationalRemnants`, not
    // re-scoped here into portfolios the surviving country does not define.
    // Asserted on collection ACCESS: a collection never touched has no mock.
    expect(db.collection.mock.calls.map((c) => c[0])).not.toContain("cabinetMembers");
  });

  it("remaps a Volkskammer deputy into the Bundestag", async () => {
    const res = await run();
    const call = db.collectionMocks["electedOfficials"].bulkWrite.mock.calls
      .flatMap(
        (c: unknown[]) =>
          c[0] as Array<{
            updateOne?: { filter: { _id: unknown }; update: { $set: Record<string, unknown> } };
          }>
      )
      .find((op) => op.updateOne && String(op.updateOne.filter._id) === String(DEPUTY))?.updateOne;
    expect(call?.update.$set.officeType).toBe("bundestag");
    expect(call?.update.$set.countryId).toBe("DE");
    expect(res.officialsRemapped).toBe(1);
  });

  it("retires an office with no counterpart instead of carrying it", async () => {
    const res = await run();
    const call = db.collectionMocks["electedOfficials"].deleteMany.mock.calls.find((c) =>
      (c[0]._id?.$in ?? []).some((id: unknown) => String(id) === String(CHAIRMAN))
    );
    expect(call).toBeDefined();
    expect(res.officialsRetired).toBe(1);
  });

  it("keeps the region's party organisations instead of deleting them", async () => {
    await run();
    expect(db.collectionMocks["statePartyOrg"].deleteMany).not.toHaveBeenCalled();
    const call = db.collectionMocks["statePartyOrg"].updateMany.mock.calls[0];
    expect(call?.[1].$set.countryId).toBe("DE");
  });

  it("remaps the office without touching the seat count", async () => {
    // The chamber's size comes from the region's `houseDistricts`, which
    // `convertRegionDoc` has not written yet when this runs. `transferRegion`
    // rescales the delegation immediately afterwards, once the size is real.
    await run();
    const call = db.collectionMocks["electedOfficials"].bulkWrite.mock.calls
      .flatMap(
        (c: unknown[]) =>
          c[0] as Array<{
            updateOne?: { filter: { _id: unknown }; update: { $set: Record<string, unknown> } };
          }>
      )
      .find((op) => op.updateOne && String(op.updateOne.filter._id) === String(DEPUTY))?.updateOne;
    expect(call?.update.$set.officeType).toBe("bundestag");
    expect(call?.update.$set.seatsHeld).toBeUndefined();
  });

  it("keeps NPP officeholders in the office their seat was carried into", async () => {
    const NPPX = new ObjectId();
    db.collection("electedOfficials").find.mockReturnValue(
      cursorOf([
        {
          _id: DEPUTY,
          officeType: "volkskammerDeputy",
          state: "SN",
          party: "7",
          seatsHeld: 60,
          nppId: NPPX,
        },
      ])
    );
    await run();
    // Most seats here are NPP-held. Nulling their office while carrying the seat
    // would leave the row intact and the politician holding nothing.
    const bulk = db.collectionMocks["npps"].updateMany.mock.calls[0];
    expect(bulk?.[1].$set).not.toHaveProperty("currentOffice");
    const one = db.collectionMocks["npps"].bulkWrite.mock.calls
      .flatMap(
        (c: unknown[]) =>
          c[0] as Array<{
            updateOne?: { filter: { _id: unknown }; update: { $set: Record<string, unknown> } };
          }>
      )
      .find((op) => op.updateOne && String(op.updateOne.filter._id) === String(NPPX))?.updateOne;
    expect(one?.update.$set["currentOffice.type"]).toBe("bundestag");
  });

  it("re-points the carried player's own office label at the new chamber", async () => {
    const CHAR = new ObjectId();
    db.collection("electedOfficials").find.mockReturnValue(
      cursorOf([
        {
          _id: DEPUTY,
          officeType: "volkskammerDeputy",
          state: "SN",
          party: "7",
          seatsHeld: 60,
          characterId: CHAR,
        },
      ])
    );
    await run();
    // `characters.currentOffice` is stored, not derived, and `actionRefresh`
    // looks the key up in the country's config: a player left holding
    // `volkskammerDeputy` in Germany matches nothing and loses their bonus.
    const call = db.collectionMocks["characters"].bulkWrite.mock.calls
      .flatMap(
        (c: unknown[]) =>
          c[0] as Array<{
            updateOne?: { filter: { _id: unknown }; update: { $set: Record<string, unknown> } };
          }>
      )
      .find((op) => op.updateOne && String(op.updateOne.filter._id) === String(CHAR))?.updateOne;
    expect(call?.update.$set["currentOffice.type"]).toBe("bundestag");
  });

  it("dissolves the delegation when the country pair has no office mapping", async () => {
    // An unregistered pair has no statement about how one constitution's offices
    // become another's. Guessing would seat people in bodies nobody mapped.
    const res = await evacuateRegionPolitics(db as unknown as Db, {
      regionId: "SN",
      fromCountryId: "PL",
      toCountryId: "RU",
      relocateToRegionId: null,
    });
    expect(res.officialsRemapped).toBe(0);
    expect(db.collectionMocks["electedOfficials"].deleteMany).toHaveBeenCalledWith({
      countryId: "PL",
      state: "SN",
    });
  });

  it("remaps a Land First Secretary to a Minister-President", async () => {
    const GOV = new ObjectId();
    db.collection("electedOfficials").find.mockReturnValue(
      cursorOf([{ _id: GOV, officeType: "governor", state: "SN", party: "7", seatsHeld: 0 }])
    );
    await run();
    const call = db.collectionMocks["electedOfficials"].bulkWrite.mock.calls
      .flatMap(
        (c: unknown[]) =>
          c[0] as Array<{
            updateOne?: { filter: { _id: unknown }; update: { $set: Record<string, unknown> } };
          }>
      )
      .find((op) => op.updateOne && String(op.updateOne.filter._id) === String(GOV))?.updateOne;
    expect(call?.update.$set.officeType).toBe("ministerPresident");
  });
});
