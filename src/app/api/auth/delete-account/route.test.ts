import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { UserPayload } from "@/lib/auth";
import type { AccountDeletionCommand } from "@/lib/db/types/user";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  verifyAuth: vi.fn<() => Promise<UserPayload | null>>(),
  clearAuthCookie: vi.fn(),
  invalidateCachedUser: vi.fn(),
  centralWriteFirst: vi.fn(),
  shadowMirrorWrite: vi.fn(),
  revokeAppleRefreshToken: vi.fn(),
  cascadeCharacterDeletion: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/auth", () => ({
  verifyAuth: mocks.verifyAuth,
  clearAuthCookie: mocks.clearAuthCookie,
}));
vi.mock("@/lib/auth/userDocCache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/userDocCache")>()),
  invalidateCachedUser: mocks.invalidateCachedUser,
}));
vi.mock("@/lib/auth/centralLogin", () => ({
  CENTRAL_WRITE_UNAVAILABLE_MESSAGE: "Central account service unavailable",
  centralWriteFirst: mocks.centralWriteFirst,
  shadowMirrorWrite: mocks.shadowMirrorWrite,
}));
vi.mock("@/lib/auth/apple", () => ({
  getAppleSignInConfig: () => ({}),
  openAppleRefreshToken: (sealed: string | undefined) => sealed,
  revokeAppleRefreshToken: mocks.revokeAppleRefreshToken,
}));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: () => ({ ok: true }) }));
vi.mock("@/lib/account/cascadeCharacterDeletion", () => ({
  cascadeCharacterDeletion: mocks.cascadeCharacterDeletion,
}));

import { DELETE } from "./route";

describe("account deletion reservation", () => {
  const id = new ObjectId();
  const userId = id.toHexString();
  const characterId = new ObjectId();
  let memory: ReturnType<typeof createTransactionalMemoryDb>["memory"];
  let payload: UserPayload;

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    const fixture = createTransactionalMemoryDb();
    memory = fixture.memory;
    mocks.getDb.mockResolvedValue(fixture.db);
    payload = {
      userId,
      iat: Math.floor(Date.now() / 1000),
      username: "test-player",
      email: "player@example.invalid",
      role: "player",
    };
    mocks.verifyAuth.mockResolvedValue(payload);
    mocks.centralWriteFirst.mockResolvedValue(true);
    mocks.revokeAppleRefreshToken.mockResolvedValue(true);
    await memory.collection("users").insertOne({
      _id: id,
      username: payload.username,
      role: "player",
      appleRefreshToken: "fake-sealed-refresh",
    });
    await memory
      .collection("characters")
      .insertOne({ _id: characterId, userId: id, name: "Player" });
  });

  it("reserves and evicts the account before the central call and keeps Apple before local removal", async () => {
    const users = memory.collection("users");
    mocks.centralWriteFirst.mockImplementationOnce(async () => {
      expect(await users.findOne({ _id: id })).toMatchObject({
        accountDeletion: {
          state: "reserved",
          reservationId: expect.any(String),
          requestedAt: expect.any(Date),
          requestedBySessionIat: payload.iat,
          workerGeneration: 1,
        },
      });
      expect(mocks.invalidateCachedUser).toHaveBeenCalledWith(userId);
      expect(mocks.cascadeCharacterDeletion).not.toHaveBeenCalled();
      expect(mocks.revokeAppleRefreshToken).not.toHaveBeenCalled();
      return true;
    });
    mocks.revokeAppleRefreshToken.mockImplementationOnce(async () => {
      expect(await memory.collection("characters").findOne({ _id: characterId })).toBeNull();
      expect(await users.findOne({ _id: id })).not.toBeNull();
      return true;
    });

    expect((await DELETE()).status).toBe(200);
    expect(await users.findOne({ _id: id })).toBeNull();
    expect(mocks.centralWriteFirst).toHaveBeenCalledExactlyOnceWith({
      op: "account-delete",
      ahdUserId: userId,
    });
    expect(mocks.revokeAppleRefreshToken).toHaveBeenCalledOnce();
    expect(mocks.shadowMirrorWrite).toHaveBeenCalledOnce();
    expect(mocks.clearAuthCookie).toHaveBeenCalledWith("user_delete_account");
    expect(
      await memory.collection("adminLogs").findOne({ action: "account_deleted_self" })
    ).toMatchObject({ username: payload.username, characterName: "Player" });
    expect(
      await memory.collection("activityLog").findOne({ type: "character_deleted" })
    ).toMatchObject({ characterId, userId: id });
  });

  it("removes every character the account holds", async () => {
    const secondId = new ObjectId();
    await memory.collection("characters").insertOne({ _id: secondId, userId: id, name: "Second" });

    expect((await DELETE()).status).toBe(200);

    expect(await memory.collection("characters").findOne({ userId: id })).toBeNull();
    const cleaned = mocks.cascadeCharacterDeletion.mock.calls.map((call) => String(call[1]));
    expect(cleaned.sort()).toEqual([String(characterId), String(secondId)].sort());
  });

  it("resumes the same reservation after interrupted local cleanup", async () => {
    const users = memory.collection("users");
    mocks.cascadeCharacterDeletion.mockRejectedValueOnce(new Error("Cleanup interrupted"));
    expect((await DELETE()).status).toBe(500);
    const before = (await users.findOne({ _id: id }))?.accountDeletion as AccountDeletionCommand;
    expect(before).toMatchObject({ state: "cascading", workerGeneration: 1 });
    expect(mocks.clearAuthCookie).not.toHaveBeenCalled();

    mocks.cascadeCharacterDeletion.mockImplementationOnce(async () => {
      expect(await users.findOne({ _id: id })).toHaveProperty(
        "accountDeletion",
        expect.objectContaining({
          state: "cascading",
          workerGeneration: 2,
          reservationId: before.reservationId,
          requestedAt: before.requestedAt,
        })
      );
    });
    expect((await DELETE()).status).toBe(200);

    expect(mocks.centralWriteFirst).toHaveBeenCalledOnce();
    expect(mocks.cascadeCharacterDeletion).toHaveBeenCalledTimes(2);
    expect(await users.findOne({ _id: id })).toBeNull();
    expect(
      await memory.collection("adminLogs").find({ action: "account_deleted_self" }).toArray()
    ).toHaveLength(1);
    expect(
      await memory.collection("activityLog").find({ type: "character_deleted" }).toArray()
    ).toHaveLength(1);
  });

  it("refuses a concurrent worker while the first request owns the lease", async () => {
    mocks.centralWriteFirst.mockImplementationOnce(async () => {
      expect((await DELETE()).status).toBe(409);
      return true;
    });

    expect((await DELETE()).status).toBe(200);
    expect(mocks.centralWriteFirst).toHaveBeenCalledOnce();
    expect(mocks.cascadeCharacterDeletion).toHaveBeenCalledOnce();
  });

  it("resumes final removal without replaying completed cleanup or Apple revocation", async () => {
    const users = memory.collection("users");
    vi.spyOn(users, "deleteOne").mockRejectedValueOnce(new Error("User removal interrupted"));

    expect((await DELETE()).status).toBe(500);
    expect(await users.findOne({ _id: id })).toHaveProperty("accountDeletion.state", "complete");
    expect((await DELETE()).status).toBe(200);

    expect(mocks.centralWriteFirst).toHaveBeenCalledOnce();
    expect(mocks.cascadeCharacterDeletion).toHaveBeenCalledOnce();
    expect(mocks.revokeAppleRefreshToken).toHaveBeenCalledOnce();
    expect(await users.findOne({ _id: id })).toBeNull();
  });

  it("preserves the reservation when the central service fails and refuses a revoked retry", async () => {
    mocks.centralWriteFirst.mockResolvedValueOnce(false);
    expect((await DELETE()).status).toBe(503);
    expect(await memory.collection("users").findOne({ _id: id })).toHaveProperty(
      "accountDeletion.state",
      "reserved"
    );
    await memory
      .collection("users")
      .updateOne({ _id: id }, { $set: { authRevokedAt: new Date() } });
    expect((await DELETE()).status).toBe(401);
    expect(mocks.centralWriteFirst).toHaveBeenCalledOnce();
    expect(mocks.cascadeCharacterDeletion).not.toHaveBeenCalled();
  });

  const revokedAt = new Date("2099-01-01T00:00:00Z");

  it.each([
    [{ authMigrationFence: null }, 409],
    [{ accountDeletion: null }, 409],
    [{ isAdmin: true }, 400],
    [{ role: "admin" }, 400],
    [{ isBanned: true }, 401],
    [{ authRevokedAt: revokedAt }, 401],
  ])("rejects guarded accounts before writing a reservation (%j)", async (fields, status) => {
    const users = memory.collection("users");
    await users.updateOne({ _id: id }, { $set: fields });
    const before = await users.findOne({ _id: id });

    expect((await DELETE()).status).toBe(status);
    expect(await users.findOne({ _id: id })).toEqual(before);
    expect(mocks.centralWriteFirst).not.toHaveBeenCalled();
  });

  it.each([{ authMigrationFence: null }, { authRevokedAt: revokedAt }])(
    "does not start deletion if the source account changes before reservation (%j)",
    async (fields) => {
      const users = memory.collection("users");
      const claim = users.findOneAndUpdate.bind(users);
      vi.spyOn(users, "findOneAndUpdate").mockImplementationOnce(async (...args) => {
        await users.updateOne({ _id: id }, { $set: fields });
        return claim(...args);
      });

      expect((await DELETE()).status).toBe(409);
      expect(await users.findOne({ _id: id })).not.toHaveProperty("accountDeletion");
      expect(mocks.centralWriteFirst).not.toHaveBeenCalled();
    }
  );
});
