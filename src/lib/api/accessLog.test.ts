import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/mongodb";
import { flushApiAccessLog, logApiAccess } from "./accessLog";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

function makeRequest(url = "https://ahd.example/api/public/v1/elections?country=US") {
  return new Request(url, {
    method: "GET",
    headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1", "user-agent": "scraper/1.0" },
  });
}

describe("logApiAccess", () => {
  const insertMany = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(getDb).mockReset();
    insertMany.mockReset().mockResolvedValue({ insertedCount: 1 });
    vi.mocked(getDb).mockResolvedValue({ collection: () => ({ insertMany }) } as never);
  });

  afterEach(async () => {
    await flushApiAccessLog();
    vi.useRealTimers();
  });

  it("coalesces requests and retains their fields and synthetic run attribution", async () => {
    logApiAccess(makeRequest(), {
      bucket: "elections",
      authType: "user-key",
      userId: "u1",
      keyId: "k1",
      status: 200,
    });
    logApiAccess(makeRequest(), { authType: "synthetic", syntheticRunId: "run-42" });

    expect(insertMany).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();

    expect(insertMany).toHaveBeenCalledTimes(1);
    expect(insertMany).toHaveBeenCalledWith(
      [
        {
          path: "/api/public/v1/elections",
          method: "GET",
          ip: "203.0.113.7",
          userAgent: "scraper/1.0",
          bucket: "elections",
          authType: "user-key",
          userId: "u1",
          keyId: "k1",
          status: 200,
          timestamp: expect.any(Date),
        },
        expect.objectContaining({ authType: "synthetic", syntheticRunId: "run-42" }),
      ],
      { ordered: false }
    );
  });

  it("bounds buffered rows and serializes batches while a write is stalled", async () => {
    const sink = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    insertMany.mockImplementationOnce(() => {
      started.resolve();
      return sink.promise;
    });
    const request = makeRequest();

    for (let i = 0; i < 64; i++) logApiAccess(request, { userId: String(i) });
    try {
      await started.promise;
      expect(insertMany).toHaveBeenCalledTimes(1);
      for (let i = 64; i < 1_064; i++) logApiAccess(request, { userId: String(i) });
      const flush = flushApiAccessLog();
      expect(flushApiAccessLog()).toBe(flush);
      await vi.runAllTimersAsync();
      expect(insertMany).toHaveBeenCalledTimes(1);
    } finally {
      sink.resolve();
    }
    await flushApiAccessLog();

    expect(insertMany).toHaveBeenCalledTimes(9);
    const batches = insertMany.mock.calls.map(([batch]) => batch);
    expect(batches.map((batch) => batch.length)).toEqual(Array(9).fill(64));
    expect(batches.flat().map((entry) => entry.userId)).toEqual(
      Array.from({ length: 576 }, (_, i) => String(i))
    );
  });

  it("isolates rejected writes and connection failures from later batches", async () => {
    vi.mocked(getDb).mockRejectedValueOnce(new Error("db down"));
    insertMany.mockRejectedValueOnce(new Error("partial write"));
    const request = makeRequest();
    for (let i = 0; i < 129; i++) logApiAccess(request, { userId: String(i) });

    await flushApiAccessLog();

    expect(insertMany).toHaveBeenCalledTimes(2);
    expect(insertMany).toHaveBeenLastCalledWith([expect.objectContaining({ userId: "128" })], {
      ordered: false,
    });
  });
});
