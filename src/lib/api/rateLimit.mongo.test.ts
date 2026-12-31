import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/utils/network", () => ({ getClientIp: vi.fn().mockResolvedValue("203.0.113.20") }));

function mockDb(findOneAndUpdate: ReturnType<typeof vi.fn>) {
  return { collection: () => ({ findOneAndUpdate }) } as never;
}

describe("mongoRateLimit", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("returns ok with remaining when under the limit", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const findOneAndUpdate = vi.fn().mockResolvedValue({ count: 2 });
    vi.mocked(getDb).mockResolvedValue(mockDb(findOneAndUpdate));

    const { mongoRateLimit } = await import("./rateLimit.mongo");
    const res = await mongoRateLimit("ip-a", 5, 60_000);

    expect(res.ok).toBe(true);
    expect(res.limit).toBe(5);
    expect(res.remaining).toBe(3);
    // window-aligned reset in the future
    expect(res.resetAt).toBeGreaterThan(Date.now());
    // atomic increment with upsert
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: expect.stringContaining("ip-a:") }),
      expect.objectContaining({ $inc: { count: 1 } }),
      expect.objectContaining({ upsert: true })
    );
  });

  it("returns not-ok with retryAfter when over the limit", async () => {
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(mockDb(vi.fn().mockResolvedValue({ count: 6 })));

    const { mongoRateLimit } = await import("./rateLimit.mongo");
    const res = await mongoRateLimit("ip-b", 5, 60_000);

    expect(res.ok).toBe(false);
    expect(res.remaining).toBe(0);
    expect(res.retryAfter).toBeGreaterThan(0);
  });
});

describe("durableRateLimit", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("keeps login and feedback from the same IP in separate quotas", async () => {
    const { POST } = await import("@/app/api/feedback/route");
    const { getDb } = await import("@/lib/mongodb");
    const { AUTH_LIMITS, FEEDBACK_LIMITS, checkRateLimit } = await import("./rateLimit");
    const { durableRateLimit } = await import("./rateLimit.mongo");
    const findOneAndUpdate = vi.fn().mockResolvedValue({ count: 1 });
    vi.mocked(getDb).mockResolvedValue(mockDb(findOneAndUpdate));

    const submitFeedback = () =>
      POST(new Request("http://localhost/api/feedback", { method: "POST", body: "{}" }));
    for (let i = 0; i < FEEDBACK_LIMITS.maxRequests; i++) {
      expect((await submitFeedback()).status).toBe(400);
    }
    expect((await submitFeedback()).status).toBe(429);
    expect(
      checkRateLimit("203.0.113.20", AUTH_LIMITS.maxRequests, AUTH_LIMITS.windowMs).remaining
    ).toBe(AUTH_LIMITS.maxRequests - 1);

    const login = await durableRateLimit(
      "login:203.0.113.20",
      AUTH_LIMITS.maxRequests,
      AUTH_LIMITS.windowMs
    );
    expect(login.remaining).toBe(AUTH_LIMITS.maxRequests - 1);
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { _id: expect.stringContaining("login:203.0.113.20:") },
      expect.any(Object),
      expect.any(Object)
    );
  });

  it("honors the durable quota after the local window expires", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const { durableRateLimit } = await import("./rateLimit.mongo");
    const count = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 2 });
    vi.mocked(getDb).mockResolvedValue(mockDb(count));
    const time = vi.spyOn(Date, "now").mockReturnValue(100);

    expect((await durableRateLimit("ip-durable-reset", 1, 1_000)).ok).toBe(true);
    time.mockReturnValue(1_101);
    expect((await durableRateLimit("ip-durable-reset", 1, 1_000)).ok).toBe(false);
    expect(count).toHaveBeenCalledTimes(2);
  });

  it("fast-rejects on the in-memory limiter without touching Mongo", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const { durableRateLimit } = await import("./rateLimit.mongo");

    // maxRequests 0 => the very first local check is already over the limit.
    const res = await durableRateLimit("ip-local-reject", 0, 60_000);

    expect(res.ok).toBe(false);
    expect(getDb).not.toHaveBeenCalled();
  });

  it("falls back to the local result if the durable store throws", async () => {
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockRejectedValue(new Error("db down"));
    const { durableRateLimit } = await import("./rateLimit.mongo");

    // Generous limit so the local check passes; Mongo then errors -> fail open.
    const res = await durableRateLimit("ip-fail-open", 100, 60_000);

    expect(res.ok).toBe(true);
    expect(getDb).toHaveBeenCalled();
  });

  it("passes maxTimeMS and times out mongoRateLimit when the store hangs", async () => {
    vi.useFakeTimers();
    try {
      const { getDb } = await import("@/lib/mongodb");
      const findOneAndUpdate = vi.fn().mockImplementation(() => new Promise(() => undefined));
      vi.mocked(getDb).mockResolvedValue(mockDb(findOneAndUpdate));
      const { mongoRateLimit, RateLimitTimeoutError } = await import("./rateLimit.mongo");

      const pending = mongoRateLimit("ip-timeout", 5, 60_000, { maxTimeMS: 250 });
      const assertion = expect(pending).rejects.toBeInstanceOf(RateLimitTimeoutError);
      await vi.advanceTimersByTimeAsync(250);
      await assertion;

      expect(findOneAndUpdate).toHaveBeenCalledWith(
        expect.any(Object),
        expect.any(Object),
        expect.objectContaining({ maxTimeMS: 250 })
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the local result if durableRateLimit times out", async () => {
    vi.useFakeTimers();
    try {
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockImplementation(() => new Promise(() => undefined));
      const { durableRateLimit } = await import("./rateLimit.mongo");

      const pending = durableRateLimit("ip-durable-timeout", 10, 60_000, { maxTimeMS: 250 });
      await vi.advanceTimersByTimeAsync(250);
      const res = await pending;

      expect(res.ok).toBe(true);
      expect(getDb).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
