import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { fetchBordersByUserIds } from "./patreonBorders";

function dbWithUsers(users: Record<string, unknown>[]): Db {
  const cursor = {
    project: () => cursor,
    toArray: async () => users,
  };
  return {
    collection: () => ({ find: () => cursor }),
  } as unknown as Db;
}

describe("fetchBordersByUserIds", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps active supporter borders while hiding lapsed and free-tier borders", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));

    const activeId = new ObjectId();
    const lapsedId = new ObjectId();
    const freeId = new ObjectId();
    const db = dbWithUsers([
      {
        _id: activeId,
        patreonProfileBorder: "gold-gradient",
        patreonHighlightColor: "#d4a24c",
        patreonTier: "supporter-plus",
        patreonExpiresAt: null,
      },
      {
        _id: lapsedId,
        patreonProfileBorder: "gold-gradient",
        patreonHighlightColor: "#d4a24c",
        patreonTier: "supporter-plus",
        patreonExpiresAt: new Date("2026-12-01T00:00:00Z"),
      },
      {
        _id: freeId,
        patreonProfileBorder: "winter-evergreen",
        patreonHighlightColor: "#abcdef",
        patreonTier: null,
        patreonExpiresAt: null,
      },
    ]);

    const borders = await fetchBordersByUserIds(db, [activeId, lapsedId, freeId]);

    expect(borders.get(activeId.toString())).toEqual({
      borderKey: "gold-gradient",
      tintColor: "#d4a24c",
    });
    expect(borders.get(lapsedId.toString())).toEqual({ borderKey: null, tintColor: null });
    expect(borders.get(freeId.toString())).toEqual({
      borderKey: "winter-evergreen",
      tintColor: null,
    });
  });

  it("hides seasonal borders outside the winter window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T12:00:00Z"));

    const id = new ObjectId();
    const db = dbWithUsers([
      {
        _id: id,
        patreonProfileBorder: "winter-evergreen",
        patreonHighlightColor: "#abcdef",
        patreonTier: "supporter-plus",
        patreonExpiresAt: null,
      },
    ]);

    const borders = await fetchBordersByUserIds(db, [id]);

    expect(borders.get(id.toString())).toEqual({ borderKey: null, tintColor: "#abcdef" });
  });
});
