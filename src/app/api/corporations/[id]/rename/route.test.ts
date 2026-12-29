import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { CORPORATION_RENAME_COST } from "@/lib/constants/corporations";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { logWireEvent } from "@/lib/wireEvent";
import { POST } from "./route";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/gameState", () => ({ getGameStateCore: async () => ({ currentTurn: 100 }) }));
vi.mock("@/lib/wireEvent", () => ({ logWireEvent: vi.fn() }));
vi.mock("@/lib/currency/corporationCapital", async (original) => ({
  ...(await original<typeof import("@/lib/currency/corporationCapital")>()),
  getCorpFxRate: async () => 1,
}));
let memory: ReturnType<typeof createInMemoryDb>, id: ObjectId, user: ObjectId, ceo: ObjectId;
beforeEach(() => {
  vi.clearAllMocks();
  memory = createInMemoryDb();
  id = new ObjectId();
  user = new ObjectId();
  ceo = new ObjectId();
  memory.seed("corporations", [
    {
      _id: id,
      name: "Original company",
      countryId: "US",
      headquartersState: "TX",
      userId: user,
      ceoId: ceo,
      liquidCurrencyCode: "USD",
      liquidCapital: 2 * CORPORATION_RENAME_COST,
      marketingStrength: 100,
    },
  ]);
  memory.seed("gameState", [
    { _id: "current", corporationActionsPaused: false, isProcessing: false },
  ]);
  vi.mocked(getDb).mockResolvedValue(memory as unknown as Db);
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: user.toHexString(), activeCharacterId: ceo.toHexString() },
  } as never);
});
const request = () =>
  POST(
    new Request("http://localhost/api/corporations/test/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Renamed company" }),
    }),
    { params: Promise.resolve({ id: id.toHexString() }) }
  );
describe("rename is limited to the CEO character", () => {
  it("refuses a sibling character on the CEO account", async () => {
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: user.toHexString(), activeCharacterId: new ObjectId().toHexString() },
    } as never);
    expect((await request()).status).toBe(403);
    expect(await memory.collection("corporations").findOne({ _id: id })).toMatchObject({
      name: "Original company",
    });
  });
  it("lets a legacy corporation without a CEO character pass by account", async () => {
    await memory.collection("corporations").updateOne({ _id: id }, { $unset: { ceoId: "" } });
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: user.toHexString(), activeCharacterId: new ObjectId().toHexString() },
    } as never);
    expect((await request()).status).toBe(200);
  });
});
describe("rename cash and obligation guard", () => {
  it("charges only once when two requests quote the same eligible cooldown", async () => {
    const results = await Promise.all([request(), request()]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await memory.collection("corporations").findOne({ _id: id })).toMatchObject({
      liquidCapital: CORPORATION_RENAME_COST,
      marketingStrength: 75,
    });
    expect(logWireEvent).toHaveBeenCalledTimes(1);
  });
  it("refuses a quote after its currency changed without debiting the new wallet", async () => {
    const collection = memory.collection("corporations");
    const update = collection.updateOne.bind(collection);
    vi.spyOn(collection, "updateOne").mockImplementation(async (...args) => {
      collection.docs[0].liquidCurrencyCode = "CAD";
      return update(...args);
    });
    expect((await request()).status).toBe(409);
    expect(collection.docs[0].liquidCapital).toBe(2 * CORPORATION_RENAME_COST);
  });
  it("charges and renames an eligible corporation once", async () => {
    expect((await request()).status).toBe(200);
    expect(await memory.collection("corporations").findOne({ _id: id })).toMatchObject({
      name: "Renamed company",
      liquidCapital: CORPORATION_RENAME_COST,
      marketingStrength: 75,
    });
    expect(logWireEvent).toHaveBeenCalledTimes(1);
  });
  it.each([
    { federalTaxArrearsAnchorByCountry: { US: 1 } },
    { operatingCashArrearsByCurrency: { USD: 1 } },
    { pendingOperatingCash: 1 },
  ])("rejects encumbered cash without changing or announcing the name: %j", async (fields) => {
    Object.assign(memory.collection("corporations").docs[0], fields);
    expect((await request()).status).toBe(409);
    expect(await memory.collection("corporations").findOne({ _id: id })).toMatchObject({
      name: "Original company",
      liquidCapital: 2 * CORPORATION_RENAME_COST,
      marketingStrength: 100,
    });
    expect(logWireEvent).not.toHaveBeenCalled();
  });
  it("rejects an intervening cash spend at the atomic update", async () => {
    const collection = memory.collection("corporations");
    const update = collection.updateOne.bind(collection);
    vi.spyOn(collection, "updateOne").mockImplementation(async (...args) => {
      collection.docs[0].liquidCapital = CORPORATION_RENAME_COST / 2;
      return update(...args);
    });
    expect((await request()).status).toBe(409);
    expect(await collection.findOne({ _id: id })).toMatchObject({
      name: "Original company",
      liquidCapital: CORPORATION_RENAME_COST / 2,
      marketingStrength: 100,
    });
    expect(logWireEvent).not.toHaveBeenCalled();
  });
});
