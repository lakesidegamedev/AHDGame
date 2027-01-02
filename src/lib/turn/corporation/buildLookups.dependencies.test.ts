import { MongoClient, ObjectId } from "mongodb";
import { expect, it, vi } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { loadCorporationLookupInputs } from "./buildLookupsLoad";

it("starts the player CEO read while sector rebasing and trade reconciliation are pending", async () => {
  const mock = createMockDb();
  const db = new MongoClient("mongodb://127.0.0.1:27017").db("unused");
  vi.spyOn(db, "collection").mockImplementation(mock.collection);
  const sectorGate = Promise.withResolvers<void>();
  const tariffsGate = Promise.withResolvers<void>();
  const embargoesGate = Promise.withResolvers<void>();
  const ceoQuery = Promise.withResolvers<void>();
  const ceoId = new ObjectId();
  mock.collection("corporations").find.mockReturnValue({
    toArray: async () => [{ _id: new ObjectId(), ceoId, ceoType: "character" }],
  });
  const characters = mock.collection("characters");
  characters.find.mockImplementation(() => {
    ceoQuery.resolve();
    return { toArray: async () => [{ _id: ceoId, stats: { businessAcumen: 75 } }] };
  });
  const sectors = mock.collection("corporateSectors");
  const embargoes = mock.collection("tradeEmbargoes");
  const tariffs = mock.collection("tariffs");
  const inputs = loadCorporationLookupInputs({
    db,
    gameState: null,
    options: undefined,
    embargoTurn: Promise.resolve(6),
    gameConfigRead: Promise.resolve(null),
    sectorReadReady: sectorGate.promise,
    reconciliation: { tariffs: tariffsGate.promise, embargoes: embargoesGate.promise },
  });
  try {
    await Promise.race([ceoQuery.promise, inputs]);
    expect(characters.find).toHaveBeenCalledWith(
      { _id: { $in: [ceoId] } },
      { projection: { "stats.businessAcumen": 1 } }
    );
    expect(sectors.find).not.toHaveBeenCalled();
    expect(embargoes.find).not.toHaveBeenCalled();
    expect(tariffs.find).not.toHaveBeenCalled();
  } finally {
    sectorGate.resolve();
    tariffsGate.resolve();
    embargoesGate.resolve();
  }
  expect((await inputs).ceoChars).toEqual([{ _id: ceoId, stats: { businessAcumen: 75 } }]);
});

it("starts the group tenure aggregate in parallel with corporations using explicit non-null match", async () => {
  const mock = createMockDb();
  const db = new MongoClient("mongodb://127.0.0.1:27017").db("unused");
  vi.spyOn(db, "collection").mockImplementation(mock.collection);
  const corpsGate = Promise.withResolvers<void>();
  const tenureQuery = Promise.withResolvers<void>();
  const directedId = new ObjectId();
  const plainId = new ObjectId();
  mock.collection("corporations").find.mockReturnValue({
    toArray: async () => {
      await corpsGate.promise;
      return [{ _id: directedId, groupDirection: { objective: "profit" } }, { _id: plainId }];
    },
  });
  const corporations = mock.collection("corporations");
  corporations.aggregate.mockImplementation(() => {
    tenureQuery.resolve();
    return {
      toArray: async () => [{ _id: directedId, count: 2, last: { startTurn: 3, endTurn: null } }],
    };
  });
  const inputs = loadCorporationLookupInputs({
    db,
    gameState: null,
    options: undefined,
    embargoTurn: Promise.resolve(6),
    gameConfigRead: Promise.resolve(null),
    reconciliation: { tariffs: Promise.resolve(), embargoes: Promise.resolve() },
  });
  try {
    await Promise.race([tenureQuery.promise, inputs]);
    expect(corporations.aggregate).toHaveBeenCalledWith([
      {
        $match: {
          $or: [
            { groupDirection: { $exists: true, $ne: null } },
            { groupReceiving: { $exists: true, $ne: null } },
          ],
        },
      },
      {
        $project: {
          count: { $size: { $ifNull: ["$ceoHistory", []] } },
          last: { $arrayElemAt: [{ $ifNull: ["$ceoHistory", []] }, -1] },
        },
      },
    ]);
  } finally {
    corpsGate.resolve();
  }
  const loaded = await inputs;
  expect(loaded.loadedCorporations).toHaveLength(2);
});
