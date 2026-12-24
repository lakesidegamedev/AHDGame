import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

const mockRequireBasicAuth = vi.fn();
const mockGetDb = vi.fn();

vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: () => mockRequireBasicAuth(),
}));

vi.mock("@/lib/mongodb", () => ({
  getDb: () => mockGetDb(),
}));

vi.mock("@/lib/utils/network", () => ({
  getClientIp: vi.fn().mockResolvedValue("127.0.0.1"),
}));

vi.mock("@/lib/audit/recordAudit", () => ({
  recordAudit: vi.fn(),
}));

vi.mock("@/lib/api/withNoStore", () => ({
  withNoStore: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

describe("/api/auth/active-character", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lets a non-admin player switch between their own characters and rejects foreign characters", async () => {
    const memory = createInMemoryDb();
    const userId = new ObjectId();
    const otherUserId = new ObjectId();
    const charA = new ObjectId();
    const charB = new ObjectId();
    const foreignChar = new ObjectId();

    memory.seed("users", [
      { _id: userId, username: "alice", activeCharacterId: charA, activeCharacterCount: 2 },
    ]);
    memory.seed("characters", [
      { _id: charA, userId, name: "Alice US", countryId: "US" },
      { _id: charB, userId, name: "Alice UK", countryId: "UK" },
      { _id: foreignChar, userId: otherUserId, name: "Bob UK", countryId: "UK" },
    ]);

    mockGetDb.mockResolvedValue(memory as unknown as Db);
    mockRequireBasicAuth.mockResolvedValue({
      ok: true,
      user: { userId: userId.toString(), username: "alice", isAdmin: false, role: "player" },
    });

    const { PATCH } = await import("./route");

    const okRes = await PATCH(
      new Request("http://localhost/api/auth/active-character", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: charB.toString() }),
      })
    );
    expect(okRes.status).toBe(200);
    const updatedUser = await memory.collection("users").findOne({ _id: userId });
    expect(updatedUser?.activeCharacterId).toEqual(charB);

    const forbiddenRes = await PATCH(
      new Request("http://localhost/api/auth/active-character", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: foreignChar.toString() }),
      })
    );
    expect(forbiddenRes.status).toBe(404);
  });

  it("has no GET handler, so a link load or prefetch cannot switch the character", async () => {
    const route = await import("./route");
    expect("GET" in route).toBe(false);
  });
});
