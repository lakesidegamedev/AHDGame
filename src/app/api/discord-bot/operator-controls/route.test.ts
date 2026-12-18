import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { createAdminLog } from "@/lib/adminLog";
import { GET, POST } from "./route";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/adminLog", () => ({ createAdminLog: vi.fn() }));
const secret = "fixture-only-purpose-scoped-token-1234567";
const url = "https://game.example/api/discord-bot/operator-controls";
const headers = {
  "x-keir-control-token": secret,
  "x-discord-operator": "100000000000000001",
  "x-discord-request": "100000000000000002",
  "content-type": "application/json",
};
const write = (surface: string, change: object) =>
  POST(new Request(url, { method: "POST", headers, body: JSON.stringify({ surface, change }) }));
describe("delegated operator controls", () => {
  let db: MockDb;
  const corpId = new ObjectId("65f000000000000000000001");
  const ceoId = new ObjectId("65f000000000000000000002");
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("KEIR_GAME_CONTROL_TOKEN", secret);
    db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 81 });
    db.collection("gameConfig").findOne.mockResolvedValue({ _id: "default" });
    db.collection("corporations").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: corpId,
          name: "Acme Holdings",
          ceoId,
          countryId: "USA",
          liquidCapital: 5_000_000_000,
          liquidCurrencyCode: "USD",
        },
      ]),
    });
    db.collection("characters").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: ceoId, name: "Larry" }]),
    });
    db.collection("currencies").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("corporations").findOne.mockResolvedValue({
      _id: corpId,
      name: "Acme Holdings",
      ceoId,
      countryId: "USA",
      liquidCapital: 5_000_000_000,
      liquidCurrencyCode: "USD",
    });
    db.collection("corporations").updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });
  });
  afterEach(() => vi.unstubAllEnvs());
  it("uses a separate credential and requires a Discord origin for writes", async () => {
    vi.stubEnv("DISCORD_BOT_API_KEY", "ordinary-private-bot-key");
    expect((await GET(new Request(url))).status).toBe(403);
    expect(
      (await GET(new Request(url, { headers: { "X-Bot-Token": "ordinary-private-bot-key" } })))
        .status
    ).toBe(403);
    expect(
      (
        await POST(
          new Request(url, { method: "POST", headers: { "x-keir-control-token": secret } })
        )
      ).status
    ).toBe(400);
  });
  it("publishes the deployed schemas and effective state from the admin controls", async () => {
    const r = await GET(new Request(url, { headers }));
    expect(r.status).toBe(200);
    const data = await r.json();
    expect(data.tools.map((t: { name: string }) => t.name)).toEqual([
      "features",
      "market",
      "corporations",
    ]);
    expect(data.tools[0].state.booleans).toHaveProperty("sectorTechTreesEnabled");
    expect(data.tools[1].inputSchema.properties).toHaveProperty("brandLoyaltyEnabled");
    expect(data.tools[2].inputSchema.properties).toHaveProperty("corporationId");
    expect(data.tools[2].inputSchema.properties).toHaveProperty("amount");
    expect(data.tools[2].state.corporations[corpId.toString()]).toMatchObject({
      name: "Acme Holdings",
      ceoName: "Larry",
      liquidCapital: 5_000_000_000,
      liquidCapitalAnchor: 5_000_000_000,
    });
  });
  it("uses the admin transition for an ordinary flag and refuses invalid and protected changes", async () => {
    expect(
      (await write("features", { kind: "boolean", key: "sectorTechTreesEnabled", value: true }))
        .status
    ).toBe(200);
    expect(db.collection("gameState").updateOne).toHaveBeenCalled();
    expect((await write("market", { madeUpFlag: true })).status).toBe(400);
    expect(
      (await write("market", { sovereignIssuanceConsolidationEnabled: true })).status
    ).toBeGreaterThanOrEqual(400);
    expect(db.collection("gameConfig").updateOne).not.toHaveBeenCalled();
  });
  it("adjusts corporation capital with audit logging and rejects invalid requests", async () => {
    const res = await write("corporations", {
      corporationId: corpId.toString(),
      amount: -2_300_000_000,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      success: true,
      corporationId: corpId.toString(),
      amountAnchor: -2_300_000_000,
      liquidCapital: 2_700_000_000,
      liquidCapitalAnchor: 2_700_000_000,
    });
    expect(db.collection("corporations").updateOne).toHaveBeenCalledWith(
      { _id: corpId },
      expect.objectContaining({
        $inc: { liquidCapital: -2_300_000_000 },
      })
    );
    expect(createAdminLog).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "system",
        action: "corporation_capital_adjusted",
        adminUsername: "Keir for Discord 100000000000000001 (request 100000000000000002)",
      })
    );
    expect((await write("corporations", { corporationId: "bad-id", amount: -100 })).status).toBe(
      400
    );
    expect(
      (await write("corporations", { corporationId: corpId.toString(), amount: 0 })).status
    ).toBe(400);
  });
});
