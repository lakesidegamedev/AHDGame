import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const userId = new ObjectId();
const firstId = new ObjectId();
const secondId = new ObjectId();
const otherId = new ObjectId();

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn(async () => ({
    ok: true,
    user: { userId: userId.toString(), username: "player" },
  })),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));

describe("/api/settings/discord-role-character", () => {
  let db: MockDb;

  beforeEach(async () => {
    db = createMockDb();
    db.collection("users");
    db.collection("characters");
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("returns ordered active profiles with private no-store caching and defaults to the first profile", async () => {
    db.collectionMocks.users.findOne.mockResolvedValue({ _id: userId });
    db.collectionMocks.characters.find.mockReturnValue({
      toArray: async () => [
        {
          _id: secondId,
          name: "Second Profile",
          countryId: "UK",
          createdAt: new Date("2026-12-20T00:00:00Z"),
        },
        {
          _id: firstId,
          name: "First Profile",
          countryId: "US",
          createdAt: new Date("2026-12-01T00:00:00Z"),
        },
      ],
    });
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.discordRoleCharacterId).toBeNull();
    expect(body.selectedCharacterId).toBe(firstId.toString());
    expect(body.characters.map((c: { id: string }) => c.id)).toEqual([
      firstId.toString(),
      secondId.toString(),
    ]);
  });

  it("saves an owned character selection, rejects unowned or malformed ids, and clears on null", async () => {
    const { PATCH } = await import("./route");

    const bad = await PATCH(
      new Request("https://game.test/api/settings/discord-role-character", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: "not-an-id" }),
      })
    );
    expect(bad.status).toBe(400);

    db.collectionMocks.characters.findOne.mockResolvedValueOnce(null);
    const foreign = await PATCH(
      new Request("https://game.test/api/settings/discord-role-character", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: otherId.toString() }),
      })
    );
    expect(foreign.status).toBe(404);

    db.collectionMocks.characters.findOne.mockResolvedValueOnce({ _id: secondId });
    db.collectionMocks.users.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
    const saved = await PATCH(
      new Request("https://game.test/api/settings/discord-role-character", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: secondId.toString() }),
      })
    );
    expect(saved.status).toBe(200);
    expect((await saved.json()).discordRoleCharacterId).toBe(secondId.toString());

    const cleared = await PATCH(
      new Request("https://game.test/api/settings/discord-role-character", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: null }),
      })
    );
    expect(cleared.status).toBe(200);
    expect((await cleared.json()).discordRoleCharacterId).toBeNull();
  });
});
