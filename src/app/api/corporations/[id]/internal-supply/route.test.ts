import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCeo, resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { getMarketSystemMode } from "@/lib/market/featureFlag";
import { logEconomicAction } from "@/lib/corporations/economicActionLog";
import { GET, POST } from "./route";
vi.mock("@/lib/corporations/economicActionLog", () => ({ logEconomicAction: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  requireCeo: vi.fn(),
  resolveCorporation: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/market/featureFlag", async (original) => ({
  ...(await original<typeof import("@/lib/market/featureFlag")>()),
  getMarketSystemMode: vi.fn(),
}));
let db: MockDb;
const id = new ObjectId();
const parentId = new ObjectId();
const userId = new ObjectId();
const corp = { _id: id, userId, totalShares: 100, shareholders: [{ shares: 100 }] };
const params = Promise.resolve({ id: "12" });
const request = (method: string, body?: object) =>
  new Request("http://localhost/api/corporations/12/internal-supply", {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("corporations");
  db.collection("corporateSectors");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: userId.toString() },
  } as never);
  vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: corp } as never);
  vi.mocked(requireCeo).mockReturnValue(null);
  vi.mocked(getMarketSystemMode).mockResolvedValue("plants");
  db.collectionMocks.corporations.find.mockReturnValue({ toArray: async () => [corp] });
  db.collectionMocks.corporations.updateOne.mockResolvedValue({ matchedCount: 1 });
  db.collectionMocks.corporateSectors.find.mockReturnValue({ toArray: async () => [] });
});
it("saves CEO settings with an authority guard and no-store", async () => {
  const r = await POST(request("POST", { priority: "own", discount: 0.1 }), { params });
  expect(r.status).toBe(200);
  expect(r.headers.get("Cache-Control")).toContain("no-store");
  expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalledWith(
    { _id: id, userId, ceoVacant: { $ne: true } },
    {
      $set: {
        internalSupplyPolicy: { priority: "own", discount: 0.1 },
        updatedAt: expect.any(Date),
      },
    }
  );
});
it("records a supply priority change for the CEO", async () => {
  const ceoId = new ObjectId();
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: { ...corp, ceoId, internalSupplyPolicy: { priority: "own", discount: 0 } },
  } as never);
  expect(
    (await POST(request("POST", { priority: "market", discount: 0 }), { params })).status
  ).toBe(200);
  expect(logEconomicAction).toHaveBeenCalledWith(
    db,
    expect.objectContaining({
      characterId: ceoId,
      actionType: "setInternalSupplyPolicy",
      result: expect.objectContaining({
        message: `${id.toHexString()} supply priority own -> market`,
      }),
    })
  );
});
it("records nothing when the save is refused", async () => {
  db.collectionMocks.corporations.updateOne.mockResolvedValue({ matchedCount: 0 });
  await POST(request("POST", { priority: "market", discount: 0 }), { params });
  expect(logEconomicAction).not.toHaveBeenCalled();
});
it("rejects unauthorized reads and writes before querying holdings", async () => {
  vi.mocked(requireCeo).mockReturnValue(new Response("Forbidden", { status: 403 }) as never);
  expect((await GET(request("GET"), { params })).status).toBe(403);
  expect(
    (await POST(request("POST", { priority: "group", discount: 0.1 }), { params })).status
  ).toBe(403);
  expect(db.collectionMocks.corporations.find).not.toHaveBeenCalled();
});
it("rejects invalid discounts, unknown policies and extra fields", async () => {
  for (const body of [
    { priority: "own", discount: 0.21 },
    { priority: "bad", discount: 0 },
    { priority: "own", discount: 0, unsafe: true },
    { priority: "own", discount: 0, transferPricing: "anything" },
  ])
    expect((await POST(request("POST", body), { params })).status).toBe(400);
  expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
});
it.each(["free", "cost", "market"])(
  "persists the validated %s internal transfer mode",
  async (transferPricing) => {
    const body = { priority: "own", discount: 0.1, transferPricing };
    expect((await POST(request("POST", body), { params })).status).toBe(200);
    expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalledWith(expect.anything(), {
      $set: { internalSupplyPolicy: body, updatedAt: expect.any(Date) },
    });
  }
);
it("reports a concurrent CEO change rather than false success", async () => {
  db.collectionMocks.corporations.updateOne.mockResolvedValue({ matchedCount: 0 });
  expect((await POST(request("POST", { priority: "own", discount: 0.1 }), { params })).status).toBe(
    409
  );
});
it("blocks changes outside physical plants mode", async () => {
  vi.mocked(getMarketSystemMode).mockResolvedValue("clearing");
  expect((await POST(request("POST", { priority: "own", discount: 0 }), { params })).status).toBe(
    400
  );
});
it("reloads persisted settings and shows only the latest delivery turn in anchor units", async () => {
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: { ...corp, internalSupplyPolicy: { priority: "own", discount: 0.1 } },
  } as never);
  db.collectionMocks.corporateSectors.find.mockReturnValue({
    toArray: async () => [
      {
        internalSupplyReceipt: {
          turn: 12,
          received: { iron: 20 },
          reserved: {},
          discountCostAnchor: -10,
        },
      },
      {
        internalSupplyReceipt: {
          turn: 12,
          received: {},
          reserved: { iron: 20 },
          discountCostAnchor: 10,
        },
      },
      {
        internalSupplyReceipt: {
          turn: 11,
          received: { iron: 999 },
          reserved: {},
          discountCostAnchor: -999,
        },
      },
    ],
  });
  const r = await GET(request("GET"), { params });
  const d = await r.json();
  expect(d.policy.priority).toBe("own");
  expect(d.received).toEqual({ iron: 20 });
  expect(d.reserved).toEqual({ iron: 20 });
  expect(d.discountCostAnchor).toBe(0);
  expect(d.lastTurn).toBe(12);
});
it("honors a fully owning parent and refuses ineffective subsidiary saves", async () => {
  db.collectionMocks.corporations.find.mockReturnValue({
    toArray: async () => [
      { ...corp, shareholders: [{ corporationId: parentId, shares: 100 }] },
      {
        _id: parentId,
        totalShares: 100,
        shareholders: [{ shares: 100 }],
        internalSupplyPolicy: { priority: "group", discount: 0.1 },
      },
    ],
  });
  expect((await (await GET(request("GET"), { params })).json()).inherited).toBe(true);
  expect((await POST(request("POST", { priority: "own", discount: 0 }), { params })).status).toBe(
    409
  );
});

it("disables internal priority while group coordination is active without deleting saved preferences", async () => {
  db.collection("gameConfig");
  db.collection("gameState");
  db.collectionMocks.gameConfig.findOne.mockResolvedValue({ groupSupplyCoordinationEnabled: true });
  db.collectionMocks.gameState.findOne.mockResolvedValue({});
  const read = await GET(request("GET"), { params });
  expect(await read.json()).toMatchObject({ available: false, groupCoordinationActive: true });
  expect((await POST(request("POST", { priority: "own", discount: 0.1 }), { params })).status).toBe(
    409
  );
  expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
});

it("keeps internal priority editable on a funded world even when legacy group coordination is flagged", async () => {
  db.collection("gameConfig");
  db.collection("gameState");
  db.collectionMocks.gameConfig.findOne.mockResolvedValue({
    groupSupplyCoordinationEnabled: true,
    producerMarketLiveFromTurn: 2,
  });
  db.collectionMocks.gameState.findOne.mockResolvedValue({ currentTurn: 10 });
  const read = await GET(request("GET"), { params });
  expect(await read.json()).toMatchObject({
    available: true,
    groupCoordinationActive: false,
    fundedMarket: true,
  });
  expect(
    (
      await POST(request("POST", { priority: "market", discount: 0, transferPricing: "cost" }), {
        params,
      })
    ).status
  ).toBe(200);
  expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalled();
});

it("persists the opt-in and rejects non-boolean settings", async () => {
  expect(
    (
      await POST(request("POST", { priority: "own", discount: 0.1, ownFirstAcrossStates: true }), {
        params,
      })
    ).status
  ).toBe(200);
  expect(
    db.collectionMocks.corporations.updateOne.mock.calls[0][1].$set.internalSupplyPolicy
      .ownFirstAcrossStates
  ).toBe(true);
  expect(
    (
      await POST(request("POST", { priority: "own", discount: 0.1, ownFirstAcrossStates: "yes" }), {
        params,
      })
    ).status
  ).toBe(400);
});
it("shows only this company's recorded hauls with separately dated anchor freight costs", async () => {
  db.collection("sourcingNetworkLoad");
  db.collectionMocks.sourcingNetworkLoad.findOne.mockResolvedValue({
    turn: 13,
    ownRouteDelivered: [
      {
        corporationId: id.toString(),
        commodity: "coal",
        originStateId: "IL",
        destStateId: "CA",
        units: 20,
        freightCharge: 100,
      },
      {
        corporationId: parentId.toString(),
        commodity: "coal",
        originStateId: "IL",
        destStateId: "CA",
        units: 50,
        freightCharge: 900,
      },
    ],
  });
  const body = await (await GET(request("GET"), { params })).json();
  expect(body.ownHaulTurn).toBe(13);
  expect(body.ownHauls).toEqual([
    {
      commodity: "coal",
      originStateId: "IL",
      destStateId: "CA",
      units: 20,
      freightPerUnitAnchor: 5,
    },
  ]);
});

it("shows an inherited group haul without exposing the parent's legacy own-only haul", async () => {
  const child = {
    ...corp,
    shareholders: [{ corporationId: parentId, shares: 100 }],
    internalSupplyPolicy: undefined,
  };
  const parent = {
    _id: parentId,
    totalShares: 100,
    shareholders: [{ shares: 100 }],
    internalSupplyPolicy: { priority: "group", discount: 0.1, ownFirstAcrossStates: true },
  };
  db.collectionMocks.corporations.find.mockReturnValue({ toArray: async () => [child, parent] });
  db.collection("sourcingNetworkLoad");
  db.collectionMocks.sourcingNetworkLoad.findOne.mockResolvedValue({
    turn: 14,
    ownRouteDelivered: [
      {
        corporationId: "group:" + parentId.toString(),
        commodity: "rare_earth",
        originStateId: "IL",
        destStateId: "CA",
        units: 15,
        freightCharge: 75,
      },
      {
        corporationId: parentId.toString(),
        commodity: "rare_earth",
        originStateId: "IL",
        destStateId: "CA",
        units: 50,
        freightCharge: 900,
      },
    ],
  });
  const body = await (await GET(request("GET"), { params })).json();
  expect(body.ownHauls).toEqual([
    {
      commodity: "rare_earth",
      originStateId: "IL",
      destStateId: "CA",
      units: 15,
      freightPerUnitAnchor: 5,
    },
  ]);
});

it("in a funded world reads own-site deliveries from the settled receipts", async () => {
  db.collection("gameConfig");
  db.collection("gameState");
  db.collectionMocks.gameConfig.findOne.mockResolvedValue({ producerMarketLiveFromTurn: 5 });
  db.collectionMocks.gameState.findOne.mockResolvedValue({ currentTurn: 21 });
  db.collectionMocks.corporateSectors.find.mockReturnValue({
    toArray: async () => [
      {
        internalSupplyReceipt: { turn: 20, received: {}, reserved: {}, discountCostAnchor: 0 },
        producerSettlement: {
          turn: 20,
          products: [
            {
              commodity: "energy",
              producedUnits: 10,
              soldUnits: 0,
              internalDeliveredUnits: 10,
              askingUnitPrice: 2,
            },
          ],
        },
      },
    ],
  });
  const body = await (await GET(request("GET"), { params })).json();
  expect(body.fundedMarket).toBe(true);
  expect(body.lastTurn).toBe(20);
  expect(body.ownSites.rows).toEqual([
    {
      commodity: "energy",
      madeUnits: 240,
      ownSiteUnits: 240,
      soldUnits: 0,
      valueAnchor: 480,
    },
  ]);
  expect(body.received).toEqual({});
  // No saved policy: own sites come first in a funded world.
  expect(body.policy.priority).toBe("own");
  expect(body.effectivePolicy.priority).toBe("own");
});

it("in a funded world keeps an explicit open market choice", async () => {
  db.collection("gameConfig");
  db.collection("gameState");
  db.collectionMocks.gameConfig.findOne.mockResolvedValue({ producerMarketLiveFromTurn: 5 });
  db.collectionMocks.gameState.findOne.mockResolvedValue({ currentTurn: 21 });
  const chosen = { ...corp, internalSupplyPolicy: { priority: "market", discount: 0 } };
  vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: chosen } as never);
  db.collectionMocks.corporations.find.mockReturnValue({ toArray: async () => [chosen] });
  const body = await (await GET(request("GET"), { params })).json();
  expect(body.policy.priority).toBe("market");
  expect(body.effectivePolicy.priority).toBe("market");
  expect(body.ownSites).toBeNull();
});
