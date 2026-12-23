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

  it("redirects GET switch cleanly to an absolute public URL with or without Referer behind a proxy", async () => {
    const memory = createInMemoryDb();
    const userId = new ObjectId();
    const charA = new ObjectId();
    const charB = new ObjectId();

    memory.seed("users", [
      { _id: userId, username: "alice", activeCharacterId: charA, activeCharacterCount: 2 },
    ]);
    memory.seed("characters", [
      { _id: charA, userId, name: "Alice US", countryId: "US" },
      { _id: charB, userId, name: "Alice UK", countryId: "UK" },
    ]);

    mockGetDb.mockResolvedValue(memory as unknown as Db);
    mockRequireBasicAuth.mockResolvedValue({
      ok: true,
      user: { userId: userId.toString(), username: "alice", isAdmin: false, role: "player" },
    });

    const { GET } = await import("./route");

    // No Referer + reverse proxy headers -> absolute /profile redirect, never relative crash.
    const noRefRes = await GET(
      new Request(`http://0.0.0.0:3000/api/auth/active-character?switch=${charB.toString()}`, {
        headers: {
          "x-forwarded-host": "ahousedividedgame.com",
          "x-forwarded-proto": "https",
        },
      })
    );
    expect(noRefRes.status).toBe(307);
    expect(noRefRes.headers.get("location")).toBe("https://ahousedividedgame.com/profile");

    // Same-origin Referer preserved behind reverse proxy.
    const sameRefRes = await GET(
      new Request(`http://0.0.0.0:3000/api/auth/active-character?switch=${charA.toString()}`, {
        headers: {
          "x-forwarded-host": "ahousedividedgame.com",
          "x-forwarded-proto": "https",
          referer: "https://ahousedividedgame.com/country/uk",
        },
      })
    );
    expect(sameRefRes.status).toBe(307);
    expect(sameRefRes.headers.get("location")).toBe("https://ahousedividedgame.com/country/uk");

    // Cross-origin Referer rejected -> safe fallback to /profile.
    const evilRefRes = await GET(
      new Request(`http://0.0.0.0:3000/api/auth/active-character?switch=${charB.toString()}`, {
        headers: {
          "x-forwarded-host": "ahousedividedgame.com",
          "x-forwarded-proto": "https",
          referer: "https://evil.example/phish",
        },
      })
    );
    expect(evilRefRes.status).toBe(307);
    expect(evilRefRes.headers.get("location")).toBe("https://ahousedividedgame.com/profile");
  });
});
