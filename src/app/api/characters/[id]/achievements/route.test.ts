import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/achievements", async () => {
  const actual = await vi.importActual<typeof import("@/lib/achievements")>("@/lib/achievements");
  return {
    ...actual,
    getAccountAchievements: vi.fn(),
    getAchievementRarityMap: vi.fn(),
    getAllAchievements: vi.fn(),
  };
});
vi.mock("@/lib/achievements/progress", () => ({
  getAchievementProgressMap: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock("@/lib/db/collections/gameState", () => ({
  getGameStatePreset: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/campaigns/campaignCurrency", () => ({
  loadCampaignCurrencyRates: vi.fn().mockResolvedValue(new Map()),
  campaignLocalRate: vi.fn().mockReturnValue(1),
}));

describe("GET /api/characters/[id]/achievements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns all account achievements across characters with earner name and earnedAt", async () => {
    const userId = new ObjectId();
    const char1Id = new ObjectId();
    const char2Id = new ObjectId();
    const achOldId = new ObjectId();
    const achSharedId = new ObjectId();

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue({
      collection: (name: string) => {
        if (name === "characters") {
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: char2Id,
              userId,
              name: "Alex Carter",
              createdAt: new Date("2026-11-16"),
              countryId: "US",
              highlightedAchievementIds: [],
              funds: 0,
            }),
          };
        }
        return {};
      },
    } as never);

    const { getAccountAchievements, getAchievementRarityMap, getAllAchievements } =
      await import("@/lib/achievements");

    const oldEarned = new Date("2026-06-01T12:00:00Z");
    const newEarned = new Date("2026-12-01T12:00:00Z");

    const defs = [
      {
        _id: achOldId,
        slug: "beta2_veteran",
        name: "Cold War Veteran",
        description: "Played during Beta 2",
        icon: "pixel_beta2_helmet",
        category: "special",
        triggerType: "manual_only",
        isHidden: false,
        order: 2,
        createdAt: oldEarned,
        updatedAt: oldEarned,
      },
      {
        _id: achSharedId,
        slug: "first_fundraise",
        name: "Passing the Hat",
        description: "Completed your first fundraise",
        icon: "pixel_first_fundraise",
        category: "action",
        triggerType: "action_count",
        isHidden: false,
        order: 21,
        createdAt: oldEarned,
        updatedAt: oldEarned,
      },
    ];

    vi.mocked(getAllAchievements).mockResolvedValue(defs as never);
    vi.mocked(getAchievementRarityMap).mockResolvedValue(
      new Map([
        [achOldId.toString(), 15],
        [achSharedId.toString(), 80],
      ])
    );
    vi.mocked(getAccountAchievements).mockResolvedValue([
      {
        achievement: defs[0] as never,
        earnedAt: oldEarned,
        characterId: char1Id,
        characterName: "Jordan Hayes",
      },
      {
        achievement: defs[1] as never,
        earnedAt: oldEarned,
        characterId: char1Id,
        characterName: "Jordan Hayes",
      },
      {
        achievement: defs[1] as never,
        earnedAt: newEarned,
        characterId: char2Id,
        characterName: "Alex Carter",
      },
    ]);

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/characters/1/achievements"), {
      params: Promise.resolve({ id: char2Id.toString() }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.totalEarned).toBe(2);
    expect(json.accountTotalEarned).toBe(2);

    const beta2 = json.achievements.find((a: { slug: string }) => a.slug === "beta2_veteran");
    expect(beta2).toMatchObject({
      earnedBy: "Jordan Hayes",
      earnedAs: "Jordan Hayes",
      earnedAt: oldEarned.toISOString(),
    });

    const shared = json.achievements.find((a: { slug: string }) => a.slug === "first_fundraise");
    expect(shared).toMatchObject({
      earnedBy: "Alex Carter",
      earnedAs: null,
      earnedAt: newEarned.toISOString(),
    });
  });
});
