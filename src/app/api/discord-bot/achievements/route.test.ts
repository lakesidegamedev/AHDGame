import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("@/lib/api/requireBotToken", () => ({
  requireBotToken: vi.fn().mockReturnValue(true),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
  BOT_READ_LIMITS: { maxRequests: 60, windowMs: 60_000 },
}));
vi.mock("@/lib/discord/botCharacterLookup", () => ({
  lookupBotCharacter: vi.fn(),
}));
vi.mock("@/lib/achievements", async () => {
  const actual = await vi.importActual<typeof import("@/lib/achievements")>("@/lib/achievements");
  return {
    ...actual,
    getAccountAchievements: vi.fn(),
  };
});

describe("GET /api/discord-bot/achievements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns all account achievements across characters with earner attribution", async () => {
    const userId = new ObjectId();
    const currentId = new ObjectId();
    const earlierId = new ObjectId();
    const achId = new ObjectId();
    const earnedAt = new Date("2026-06-15T10:00:00Z");

    const { lookupBotCharacter } = await import("@/lib/discord/botCharacterLookup");
    vi.mocked(lookupBotCharacter).mockResolvedValue({
      ok: true,
      db: {} as never,
      character: {
        _id: currentId,
        userId,
        name: "Alex Carter",
        highlightedAchievementIds: [],
      } as never,
    });

    const { getAccountAchievements } = await import("@/lib/achievements");
    vi.mocked(getAccountAchievements).mockResolvedValue([
      {
        achievement: {
          _id: achId,
          slug: "beta2_veteran",
          name: "Cold War Veteran",
          description: "Played during Beta 2",
          icon: "pixel_beta2_helmet",
          category: "special",
          triggerType: "manual_only",
          isHidden: false,
          order: 2,
          createdAt: earnedAt,
          updatedAt: earnedAt,
        },
        earnedAt,
        characterId: earlierId,
        characterName: "Jordan Hayes",
      },
    ]);

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/discord-bot/achievements"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.found).toBe(true);
    expect(json.totalEarned).toBe(1);
    expect(json.achievements[0]).toMatchObject({
      slug: "beta2_veteran",
      earnedBy: "Jordan Hayes",
      earnedAs: "Jordan Hayes",
      earnedAt: earnedAt.toISOString(),
    });
  });
});
