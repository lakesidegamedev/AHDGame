import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { GET, clearCrisesCache } from "./route";
import { getDb } from "@/lib/mongodb";
import { listCrises, type CrisisListResult } from "@/lib/crises/queries/crisisQueries";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/crises/queries/crisisQueries", () => ({ listCrises: vi.fn() }));

const mockDb = {} as Db;

function makeResult(turn: number): CrisisListResult {
  return {
    crises: [],
    currentTurn: turn,
    startingYear: 1979,
    preIterationTurns: 0,
    preIterationActive: false,
    regionNames: {},
  };
}

beforeEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  clearCrisesCache(mockDb);
  vi.mocked(getDb).mockResolvedValue(mockDb);
});

describe("GET /api/crises", () => {
  it("caches normalized scope/status lookups and sets shared Cache-Control", async () => {
    vi.mocked(listCrises).mockResolvedValueOnce(makeResult(42));

    const first = await GET(new Request("http://localhost/api/crises?scope=global&status=active"));
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe(
      "public, s-maxage=15, stale-while-revalidate=30, no-transform"
    );
    expect((await first.json()).currentTurn).toBe(42);

    const second = await GET(new Request("http://localhost/api/crises?scope=global&status=active"));
    expect((await second.json()).currentTurn).toBe(42);
    expect(listCrises).toHaveBeenCalledTimes(1);

    vi.mocked(listCrises).mockResolvedValueOnce(makeResult(43));
    const other = await GET(new Request("http://localhost/api/crises?scope=country&status=all"));
    expect((await other.json()).currentTurn).toBe(43);
    expect(listCrises).toHaveBeenCalledTimes(2);
  });

  it("refreshes after TTL expiration", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T00:00:00Z"));
    vi.mocked(listCrises).mockResolvedValueOnce(makeResult(50));

    await GET(new Request("http://localhost/api/crises"));
    vi.setSystemTime(new Date("2026-12-08T00:00:16Z"));
    vi.mocked(listCrises).mockResolvedValueOnce(makeResult(51));

    const refreshed = await GET(new Request("http://localhost/api/crises"));
    expect((await refreshed.json()).currentTurn).toBe(51);
    expect(listCrises).toHaveBeenCalledTimes(2);
  });
});
