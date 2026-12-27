import { afterEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/lib/db/types/user";
import { ObjectId } from "mongodb";
import { SignJWT } from "jose";

const findOne = vi.hoisted(() => vi.fn());
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/collections", () => ({
  getUsersCollection: () => ({ findOne }),
}));
vi.mock("@/lib/config/validatedEnv", () => ({
  getValidatedEnv: () => ({ AUTH_SECRET: "test-secret-for-deletion-admission" }),
}));

const user = { username: "cached-user" } as User;

describe("userDocCache", () => {
  afterEach(() => {
    findOne.mockReset();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("caps cached documents and evicts the least recently used user", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { getCachedUser, setCachedUser } = await import("./userDocCache");

    for (let index = 0; index < 3_000; index++) {
      setCachedUser(`user-${index}`, user);
    }

    expect(getCachedUser("user-0")).toBe(user);
    setCachedUser("user-3000", user);

    expect(getCachedUser("user-0")).toBe(user);
    expect(getCachedUser("user-1")).toBeUndefined();
    expect(getCachedUser("user-3000")).toBe(user);
  });

  it("evicts a cached profile when a deletion marker is loaded", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { getCachedUser, setCachedUser } = await import("./userDocCache");
    setCachedUser("user", user);

    setCachedUser("user", { ...user, accountDeletion: undefined });

    expect(getCachedUser("user")).toBeUndefined();
  });

  it.each([null, { state: "reserved" }])(
    "denies an otherwise valid session when a remote deletion takes effect (%j)",
    async (accountDeletion) => {
      vi.stubEnv("NODE_ENV", "production");
      const cache = await import("./userDocCache");
      const { getAuthUserFromToken, getJwtSecret } = await import("@/lib/auth");
      const _id = new ObjectId();
      const userId = _id.toHexString();
      const token = await new SignJWT({
        userId,
        username: user.username,
        role: "player",
        email: "player@example.invalid",
      })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(getJwtSecret());

      cache.setCachedUser(userId, { ...user, _id, role: "player" });
      const activeProjection = {
        _id,
        role: "player",
        isAdmin: false,
        authRevokedAt: undefined,
        activeCharacterId: undefined,
      };
      findOne
        .mockResolvedValueOnce(activeProjection)
        .mockResolvedValueOnce({ ...activeProjection, accountDeletion });
      expect(await getAuthUserFromToken(token)).toMatchObject({ userId });
      expect(await getAuthUserFromToken(token)).toBeNull();
      expect(findOne).toHaveBeenLastCalledWith(
        { _id },
        {
          readPreference: "primary",
          projection: {
            accountDeletion: 1,
            isBanned: 1,
            authRevokedAt: 1,
            activeCharacterId: 1,
            role: 1,
            isAdmin: 1,
          },
        }
      );
      expect(cache.getCachedUser(userId)).toBeUndefined();
    }
  );

  it("rejects a deletion marker on a fresh account read", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { getAuthUserFromToken, getJwtSecret } = await import("@/lib/auth");
    const _id = new ObjectId();
    const token = await new SignJWT({
      userId: _id.toHexString(),
      username: user.username,
      role: "player",
      email: "player@example.invalid",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(getJwtSecret());
    findOne.mockResolvedValueOnce({ _id, role: "player", accountDeletion: null });
    expect(await getAuthUserFromToken(token)).toBeNull();
  });
});
