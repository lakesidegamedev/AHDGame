import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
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
  beforeEach(() => {
    vi.stubEnv("KEIR_GAME_CONTROL_TOKEN", secret);
    db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 81 });
    db.collection("gameConfig").findOne.mockResolvedValue({ _id: "default" });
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
    expect(data.tools.map((t: { name: string }) => t.name)).toEqual(["features", "market"]);
    expect(data.tools[0].state.booleans).toHaveProperty("sectorTechTreesEnabled");
    expect(data.tools[1].inputSchema.properties).toHaveProperty("brandLoyaltyEnabled");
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
});
