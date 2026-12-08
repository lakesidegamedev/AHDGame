import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { GET, PATCH, clearGameTimeCache } from "./route";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: vi.fn() }));

let db: Db;

beforeEach(async () => {
  vi.useRealTimers();
  db = createInMemoryDb() as unknown as Db;
  clearGameTimeCache(db);
  await db.collection("gameState").insertOne({
    _id: "current",
    currentTurn: 120,
    currentYear: 1984,
    isActive: true,
    iteration: { type: "Iteration", number: 2 },
  } as never);
  vi.mocked(getDb).mockResolvedValue(db);
  vi.mocked(requireAdmin).mockResolvedValue({
    ok: true,
    user: { userId: "admin", isAdmin: true },
  } as never);
});

describe("GET /api/game-time", () => {
  it("caches reads for 5s and sets shared Cache-Control headers", async () => {
    const findOneSpy = vi.spyOn(db.collection("gameState"), "findOne");

    const first = await GET();
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe(
      "public, s-maxage=5, stale-while-revalidate=10, no-transform"
    );
    expect(await first.json()).toEqual({
      currentTurn: 120,
      currentYear: 1984,
      isActive: true,
      iteration: { type: "Iteration", number: 2 },
    });

    await db.collection("gameState").updateOne({ _id: "current" } as never, {
      $set: { currentTurn: 121 },
    });

    const cached = await GET();
    expect((await cached.json()).currentTurn).toBe(120);
    expect(findOneSpy).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 6_000);
    const refreshed = await GET();
    expect((await refreshed.json()).currentTurn).toBe(121);
    expect(findOneSpy).toHaveBeenCalledTimes(2);
  });

  it("invalidates the cached response on PATCH", async () => {
    await GET();
    const res = await PATCH(
      new Request("http://localhost/api/game-time", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ iteration: { type: "Iteration", number: 3 } }),
      })
    );
    expect(res.status).toBe(200);

    const after = await GET();
    expect((await after.json()).iteration).toEqual({ type: "Iteration", number: 3 });
  });
});
