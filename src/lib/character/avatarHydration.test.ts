import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";

const toArray = vi.fn();
const find = vi.fn(() => ({ toArray }));
vi.mock("@/lib/db/repositories/users", () => ({
  usersCollection: () => ({ find }),
}));

import { hydrateCharacterAvatars } from "./avatarHydration";

describe("hydrateCharacterAvatars", () => {
  const db = {} as Db;

  it("fills an empty avatar with the linked square Discord avatar", async () => {
    const userId = new ObjectId();
    toArray.mockResolvedValueOnce([
      { _id: userId, discordId: "123456789", discordAvatar: "abc123hash" },
    ]);

    const rows = await hydrateCharacterAvatars(db, [{ avatarUrl: null, userId }]);

    expect(rows[0].avatarUrl).toBe("https://cdn.discordapp.com/avatars/123456789/abc123hash.png");
    expect(find).toHaveBeenCalledWith(
      { _id: { $in: [userId] } },
      { projection: { _id: 1, discordId: 1, discordAvatar: 1 } }
    );
  });

  it("keeps an uploaded avatar and never looks up users", async () => {
    find.mockClear();
    const rows = await hydrateCharacterAvatars(db, [
      { avatarUrl: "/api/uploads/avatars/me.webp", userId: new ObjectId() },
    ]);

    expect(rows[0].avatarUrl).toBe("/api/uploads/avatars/me.webp");
    expect(find).not.toHaveBeenCalled();
  });

  it("ignores Google-only accounts and rows with no user", async () => {
    const googleOnly = new ObjectId();
    toArray.mockResolvedValueOnce([{ _id: googleOnly, discordId: null, discordAvatar: null }]);

    const rows = await hydrateCharacterAvatars(db, [
      { avatarUrl: "", userId: googleOnly },
      { avatarUrl: null, userId: null },
    ]);

    expect(rows[0].avatarUrl).toBe("");
    expect(rows[1].avatarUrl).toBeNull();
  });

  it("uses the Discord default avatar when the account has no custom picture", async () => {
    const userId = new ObjectId();
    toArray.mockResolvedValueOnce([{ _id: userId, discordId: "123456783", discordAvatar: null }]);

    const rows = await hydrateCharacterAvatars(db, [{ avatarUrl: null, userId }]);

    expect(rows[0].avatarUrl).toBe("https://cdn.discordapp.com/embed/avatars/3.png");
  });
});
