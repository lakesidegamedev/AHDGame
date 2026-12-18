import { describe, expect, it, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  ACTIVE_LOGIN_WINDOW_MS,
  SUMMARY_REFRESH_INTERVAL_MS,
  buildDeterministicNotificationSummary,
  isNotificationSummaryStale,
  isUserActiveInLast24h,
  refreshActiveUsersNotificationSummaries,
  refreshNotificationSummaryIfStale,
} from "./summaryService";

vi.mock("@/lib/ai/ollamaClient", () => ({
  callOllamaChat: vi.fn(),
  parseJsonObjectFromText: (text: string) => {
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return null;
    }
  },
}));

describe("summaryService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("enforces the 24-hour login window and 6-hour refresh interval", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    expect(
      isUserActiveInLast24h(new Date(now.getTime() - ACTIVE_LOGIN_WINDOW_MS + 1000), now)
    ).toBe(true);
    expect(
      isUserActiveInLast24h(new Date(now.getTime() - ACTIVE_LOGIN_WINDOW_MS - 1000), now)
    ).toBe(false);
    expect(isUserActiveInLast24h(null, now)).toBe(false);
    expect(
      isUserActiveInLast24h(
        new Date(now.getTime() - 10 * ACTIVE_LOGIN_WINDOW_MS),
        now,
        new Date(now.getTime() - 1000)
      )
    ).toBe(true);

    expect(isNotificationSummaryStale(undefined, now)).toBe(true);
    expect(isNotificationSummaryStale({ nextRefreshAt: new Date(now.getTime() - 1000) }, now)).toBe(
      true
    );
    expect(
      isNotificationSummaryStale({ nextRefreshAt: new Date(now.getTime() + 60_000) }, now)
    ).toBe(false);
  });

  it("skips Ollama Cloud when there are fewer than 3 unread items and resets timer for 6h", async () => {
    const { callOllamaChat } = await import("@/lib/ai/ollamaClient");
    const db = createMockDb();
    const userId = new ObjectId();
    const now = new Date("2026-12-18T12:00:00Z");

    db.collection("users").findOne.mockResolvedValue({
      _id: userId,
      lastLogin: new Date(now.getTime() - 60 * 60 * 1000),
      notificationBundleUserIds: [],
    });
    db.collection("users").findOneAndUpdate.mockResolvedValue({ _id: userId });
    db.collection("notifications").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: new ObjectId(),
          userId,
          type: "bill_vote_open",
          title: "Vote on HR 42",
          message: "Floor vote is open.",
          read: false,
          createdAt: now,
        },
      ]),
    });

    const result = await refreshNotificationSummaryIfStale(db as unknown as Db, userId, {
      now,
      reason: "login",
    });

    expect(callOllamaChat).not.toHaveBeenCalled();
    expect(result).not.toBeNull();
    expect(result?.model).toBe("local");
    expect(result?.actionCount).toBe(1);
    expect(result?.nextRefreshAt.getTime()).toBe(now.getTime() + SUMMARY_REFRESH_INTERVAL_MS);
  });

  it("skips Ollama Cloud when source fingerprint is unchanged and only resets the 6h timer", async () => {
    const { callOllamaChat } = await import("@/lib/ai/ollamaClient");
    const db = createMockDb();
    const userId = new ObjectId();
    const now = new Date("2026-12-18T12:00:00Z");
    const row = {
      _id: new ObjectId(),
      userId,
      type: "bill_vote_open" as const,
      title: "Vote on HR 42",
      message: "Floor vote is open.",
      read: false,
      createdAt: now,
    };
    const prior = buildDeterministicNotificationSummary(
      [row, { ...row, _id: new ObjectId() }, { ...row, _id: new ObjectId() }],
      new Date(now.getTime() - 7 * 60 * 60 * 1000)
    );
    prior.sourceFingerprint = buildDeterministicNotificationSummary([row], now).sourceFingerprint;

    db.collection("users").findOne.mockResolvedValue({
      _id: userId,
      lastLogin: new Date(now.getTime() - 60 * 60 * 1000),
      notificationSummary: prior,
    });
    db.collection("users").findOneAndUpdate.mockResolvedValue({ _id: userId });
    db.collection("notifications").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([row]),
    });

    const result = await refreshNotificationSummaryIfStale(db as unknown as Db, userId, {
      now,
      reason: "cron",
    });

    expect(callOllamaChat).not.toHaveBeenCalled();
    expect(result?.nextRefreshAt.getTime()).toBe(now.getTime() + SUMMARY_REFRESH_INTERVAL_MS);
  });

  it("calls Ollama Cloud for 3+ unread alerts and strips any em/en dashes from output", async () => {
    const { callOllamaChat } = await import("@/lib/ai/ollamaClient");
    vi.mocked(callOllamaChat).mockResolvedValue({
      content: JSON.stringify({
        headline: "Two votes open \u2014 act soon",
        bullets: ["Vote on Tax Bill \u2013 closes soon", "3 corporate bond updates"],
      }),
      model: "deepseek-v4.1-flash:1214",
      promptTokens: 80,
      completionTokens: 40,
    });

    const db = createMockDb();
    const userId = new ObjectId();
    const now = new Date("2026-12-18T12:00:00Z");

    db.collection("users").findOne.mockResolvedValue({
      _id: userId,
      lastLogin: new Date(now.getTime() - 2 * 60 * 60 * 1000),
    });
    db.collection("users").findOneAndUpdate.mockResolvedValue({ _id: userId });
    db.collection("notifications").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: new ObjectId(),
          userId,
          type: "bill_vote_open",
          title: "Tax Bill",
          message: "Vote open",
          read: false,
          createdAt: now,
        },
        {
          _id: new ObjectId(),
          userId,
          type: "election_opened",
          title: "Primary open",
          message: "Filing open",
          read: false,
          createdAt: now,
        },
        {
          _id: new ObjectId(),
          userId,
          type: "corp_credit_rating_change",
          title: "Rating BBB+",
          message: "Credit stable",
          read: false,
          createdAt: now,
        },
      ]),
    });

    const result = await refreshNotificationSummaryIfStale(db as unknown as Db, userId, {
      now,
      reason: "login",
    });

    expect(callOllamaChat).toHaveBeenCalledOnce();
    expect(result?.model).toBe("deepseek-v4.1-flash:1214");
    expect(result?.headline).not.toContain("\u2014");
    expect(result?.bullets[0]).not.toContain("\u2013");
    expect(result?.nextRefreshAt.getTime()).toBe(now.getTime() + SUMMARY_REFRESH_INTERVAL_MS);
  });

  it("cron sweep queries players active via login or session activity in the last 24h", async () => {
    const db = createMockDb();
    const now = new Date("2026-12-18T12:00:00Z");
    db.collection("users").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const stats = await refreshActiveUsersNotificationSummaries(db as unknown as Db, now);
    expect(stats).toEqual({ checked: 0, refreshed: 0, failed: 0 });
    const [query] = db.collection("users").find.mock.calls[0] as [Record<string, unknown>];
    const cutoff = new Date(now.getTime() - ACTIVE_LOGIN_WINDOW_MS);
    expect(query).toMatchObject({
      isBanned: { $ne: true },
      $and: [
        {
          $or: [{ lastLogin: { $gte: cutoff } }, { lastActivity: { $gte: cutoff } }],
        },
        {
          $or: [
            { notificationSummary: { $exists: false } },
            { "notificationSummary.nextRefreshAt": { $lte: now } },
          ],
        },
      ],
    });
  });
});
