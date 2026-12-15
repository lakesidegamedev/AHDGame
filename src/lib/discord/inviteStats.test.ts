import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

describe("fetchDiscordInviteStats", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("parses member and online counts from the Discord invite API", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          guild: { name: "A House Divided - Online Political Sim/RPG" },
          approximate_member_count: 299,
          approximate_presence_count: 49,
        }),
        { status: 200 }
      )
    );

    const { fetchDiscordInviteStats } = await import("@/lib/discord/inviteStats");
    const stats = await fetchDiscordInviteStats({ forceRefresh: true });

    expect(stats).toEqual({
      guildName: "A House Divided - Online Political Sim/RPG",
      memberCount: 299,
      onlineCount: 49,
    });
  });

  it("returns null when the invite payload is missing counts", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ guild: { name: "Test Guild" } }), { status: 200 })
    );

    const { fetchDiscordInviteStats } = await import("@/lib/discord/inviteStats");
    const stats = await fetchDiscordInviteStats({ forceRefresh: true });

    expect(stats).toBeNull();
  });

  it("omits cold landing stats while one refresh runs and aborts it at the deadline", async () => {
    vi.useFakeTimers();
    const upstream = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(upstream.promise);
    const { getCachedDiscordInviteStats, refreshLandingDiscordInviteStats } =
      await import("@/lib/discord/inviteStats");

    expect(getCachedDiscordInviteStats()).toBeNull();
    const refresh = refreshLandingDiscordInviteStats();
    const coalesced = refreshLandingDiscordInviteStats();
    expect(fetch).toHaveBeenCalledOnce();
    expect(getCachedDiscordInviteStats()).toBeNull();
    const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all([refresh, coalesced]);
    expect(signal?.aborted).toBe(true);
    upstream.resolve(
      Response.json({ approximate_member_count: 350, approximate_presence_count: 50 })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(getCachedDiscordInviteStats()).toBeNull();
    await refreshLandingDiscordInviteStats();
    expect(fetch).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(28_000);
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ approximate_member_count: 400, approximate_presence_count: 55 })
    );
    await refreshLandingDiscordInviteStats();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(getCachedDiscordInviteStats()?.memberCount).toBe(400);
  });

  it("serves last-good landing stats and lets force refresh bypass the cache and active refresh", async () => {
    vi.useFakeTimers();
    const slowBody = Promise.withResolvers<unknown>();
    const slowResponse = Response.json({});
    vi.spyOn(slowResponse, "json").mockReturnValue(slowBody.promise);
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        Response.json({ approximate_member_count: 300, approximate_presence_count: 30 })
      )
      .mockResolvedValueOnce(slowResponse)
      .mockResolvedValueOnce(
        Response.json({ approximate_member_count: 500, approximate_presence_count: 50 })
      );
    const {
      fetchDiscordInviteStats,
      getCachedDiscordInviteStats,
      refreshLandingDiscordInviteStats,
    } = await import("@/lib/discord/inviteStats");

    await refreshLandingDiscordInviteStats();
    await refreshLandingDiscordInviteStats();
    expect(fetch).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const refresh = refreshLandingDiscordInviteStats();
    expect(getCachedDiscordInviteStats()?.memberCount).toBe(300);
    await fetchDiscordInviteStats({ forceRefresh: true });
    expect(vi.mocked(fetch).mock.calls[2][1]?.cache).toBe("no-store");
    slowBody.resolve({ approximate_member_count: 350, approximate_presence_count: 35 });
    await refresh;
    expect(getCachedDiscordInviteStats()?.memberCount).toBe(500);
  });
});
