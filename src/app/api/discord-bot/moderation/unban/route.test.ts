import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: {},
  findUsers: vi.fn(),
  findUser: vi.fn(),
  findCharacters: vi.fn(),
  clearAccountBan: vi.fn(),
  createModAuditLog: vi.fn(),
  token: "1".repeat(64),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: () => mocks.db }));
vi.mock("@/lib/db/repositories/users", () => ({
  usersCollection: () => ({ find: mocks.findUsers, findOne: mocks.findUser }),
}));
vi.mock("@/lib/db/repositories/characters", () => ({
  charactersCollection: () => ({ find: mocks.findCharacters }),
}));
vi.mock("@/lib/account/clearAccountBan", () => ({ clearAccountBan: mocks.clearAccountBan }));
vi.mock("@/lib/modAuditLog", () => ({ createModAuditLog: mocks.createModAuditLog }));
vi.mock("@/lib/config/services", () => ({ servicesConfig: { andyUnbanToken: () => mocks.token } }));

import { POST } from "./route";

const actor = { _id: new ObjectId(), username: "Moderator", role: "moderator" };
const player = { _id: new ObjectId(), username: "TestPlayer", role: "player", isBanned: true };
const payload = {
  actorDiscordId: "123456789012345678",
  messageId: "223456789012345678",
  requestedAt: new Date().toISOString(),
  targets: ["Test Player."],
};
const cursor = (rows: unknown[]) => ({ limit: () => cursor(rows), toArray: async () => rows });

function request(body = payload, token = mocks.token) {
  return new Request("https://game.example/api/discord-bot/moderation/unban", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Andy moderator unbans", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.findUsers.mockReturnValueOnce(cursor([actor])).mockReturnValueOnce(cursor([player]));
    mocks.findCharacters.mockReturnValue(cursor([{ _id: new ObjectId(), userId: player._id }]));
    mocks.clearAccountBan.mockResolvedValue(true);
    mocks.findUser.mockResolvedValue({ isBanned: false });
  });

  it("uses the current linked moderator, a unique target, canonical unban and readback", async () => {
    const response = await POST(request());
    expect(await response.json()).toEqual({
      results: [{ target: "Test Player.", state: "unbanned" }],
    });
    expect(mocks.findCharacters).toHaveBeenCalledWith(
      { name: "Test Player." },
      expect.objectContaining({
        collation: expect.objectContaining({
          strength: 2,
          alternate: "shifted",
          maxVariable: "punct",
        }),
      })
    );
    expect(mocks.clearAccountBan).toHaveBeenCalledWith(
      mocks.db,
      player._id,
      new Date(payload.requestedAt)
    );
    expect(mocks.createModAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        moderatorId: actor._id.toHexString(),
        action: "unban_user",
        targetUserId: player._id.toHexString(),
      })
    );
  });

  it("rejects other credentials and stale requests prior to account lookup", async () => {
    expect((await POST(request(payload, "2".repeat(64)))).status).toBe(403);
    expect(
      (await POST(request({ ...payload, requestedAt: new Date(0).toISOString() }))).status
    ).toBe(400);
    expect(mocks.findUsers).not.toHaveBeenCalled();
  });

  it("rejects malformed Discord IDs before looking up the requester", async () => {
    expect((await POST(request({ ...payload, actorDiscordId: "12345678901234567a" }))).status).toBe(
      400
    );
    expect((await POST(request({ ...payload, messageId: "+12345678901234567" }))).status).toBe(400);
    expect(mocks.findUsers).not.toHaveBeenCalled();
  });

  it("uses the current game role for a Discord-verified moderator with migrated sign-in", async () => {
    const migratedActor = { ...actor, authMigrationFence: { v: 1 } };
    mocks.findUsers
      .mockReset()
      .mockImplementationOnce((filter) => {
        expect(filter).toEqual({ discordId: payload.actorDiscordId });
        return cursor([migratedActor]);
      })
      .mockReturnValueOnce(cursor([player]));
    expect((await POST(request())).status).toBe(200);
    expect(mocks.createModAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ moderatorId: migratedActor._id.toHexString() })
    );
  });

  it("rejects Discord users without current game moderator permissions", async () => {
    mocks.findUsers.mockReset().mockReturnValue(cursor([{ ...actor, role: "junior_dev" }]));
    expect((await POST(request())).status).toBe(403);
    expect(mocks.clearAccountBan).not.toHaveBeenCalled();
  });

  it("refuses ambiguous and protected accounts", async () => {
    mocks.findUsers
      .mockReset()
      .mockReturnValueOnce(cursor([actor]))
      .mockReturnValueOnce(cursor([player, actor]))
      .mockReturnValueOnce(cursor([actor]))
      .mockReturnValueOnce(cursor([{ ...player, isAdmin: true }]));
    expect(await (await POST(request())).json()).toEqual({
      results: [{ target: "Test Player.", state: "ambiguous" }],
    });
    expect(await (await POST(request())).json()).toEqual({
      results: [{ target: "Test Player.", state: "protected" }],
    });
    expect(mocks.clearAccountBan).not.toHaveBeenCalled();
  });

  it("does not claim success or make an audit entry when the ban changed", async () => {
    mocks.clearAccountBan.mockResolvedValue(false);
    expect(await (await POST(request())).json()).toEqual({
      results: [{ target: "Test Player.", state: "ban_changed" }],
    });
    expect(mocks.createModAuditLog).not.toHaveBeenCalled();
  });
});
