import { afterEach, describe, expect, it, vi } from "vitest";

const { getDb, getGameState, getLatestCompletedTurnRealTime } = vi.hoisted(() => ({
  getDb: vi.fn(),
  getGameState: vi.fn(),
  getLatestCompletedTurnRealTime: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb }));
vi.mock("@/lib/db/repositories/gameState", () => ({
  gameStateCollection: () => ({ findOne: getGameState }),
}));
vi.mock("@/lib/turn/turnLogQueries", () => ({ getLatestCompletedTurnRealTime }));
import { GET } from "./route";

afterEach(() => {
  vi.restoreAllMocks();
  delete globalThis.__ahdStartupMigrationsReady;
});

describe("readiness", () => {
  it("reports a stale turn without failing readiness", async () => {
    globalThis.__ahdStartupMigrationsReady = true;
    getDb.mockResolvedValue({ command: vi.fn().mockResolvedValue({ ok: 1 }) });
    getGameState.mockResolvedValue({});
    getLatestCompletedTurnRealTime.mockResolvedValue(new Date(Date.now() - 91 * 60_000));
    const response = await GET();
    expect(response.status).toBe(200);
    expect((await response.json()).checks.turn).toBe("degraded");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("keeps readiness when heartbeat lookup fails after a successful ping", async () => {
    globalThis.__ahdStartupMigrationsReady = true;
    getDb.mockResolvedValue({ command: vi.fn().mockResolvedValue({ ok: 1 }) });
    getGameState.mockRejectedValue(new Error("heartbeat unavailable"));
    const response = await GET();
    expect(response.status).toBe(200);
    expect((await response.json()).checks.turn).toBe("degraded");
  });

  it("rejects requests before startup migrations complete", async () => {
    getDb.mockResolvedValue({ command: vi.fn().mockResolvedValue({ ok: 1 }) });
    getGameState.mockResolvedValue(null);
    const response = await GET();
    expect(response.status).toBe(503);
    expect((await response.json()).reasons).toContain("startup_migrations_incomplete");
  });

  it("rejects a closed Mongo client", async () => {
    globalThis.__ahdStartupMigrationsReady = true;
    getDb.mockResolvedValue({ command: vi.fn().mockRejectedValue(new Error("closed")) });
    const response = await GET();
    expect(response.status).toBe(503);
    expect((await response.json()).reasons).toContain("mongodb_unavailable");
  });

  it("bounds an unreachable connection", async () => {
    vi.useFakeTimers();
    globalThis.__ahdStartupMigrationsReady = true;
    getDb.mockReturnValue(new Promise(() => {}));
    const pending = GET();
    await vi.advanceTimersByTimeAsync(2000);
    expect((await pending).status).toBe(503);
    vi.useRealTimers();
  });
});
