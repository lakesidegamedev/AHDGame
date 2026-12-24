import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { COUNTRY_ORDER } from "@/lib/constants/countries";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireBotToken", () => ({ requireBotToken: vi.fn(() => true) }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
  BOT_FINANCIAL_LIMITS: { maxRequests: 20, windowMs: 60_000 },
}));
vi.mock("@/lib/currency/corporationCapital", () => ({
  loadFxRatesByCurrency: vi.fn(async () => new Map()),
  fxRateForCorpFromMap: vi.fn(() => 1),
  corpLiquidCapitalToAnchor: vi.fn((amount: number) => amount),
}));

describe("POST /api/discord-bot/sync-roles query budget", () => {
  let db: MockDb;
  const userId = new ObjectId();
  const characterId = new ObjectId();

  beforeEach(async () => {
    db = createMockDb();
    for (const collection of [
      "users",
      "characters",
      "corporations",
      "exchangeRates",
      "centralBanks",
      "electedOfficials",
      "countryState",
      "governmentFormations",
      "parliamentaryGovernments",
    ]) {
      db.collection(collection);
    }

    db.collectionMocks.users.find.mockReturnValue({
      project() {
        return this;
      },
      toArray: async () => [{ _id: userId, discordId: "discord-linked" }],
    });
    db.collectionMocks.characters.find.mockReturnValue({
      project() {
        return this;
      },
      toArray: async () => [
        {
          _id: characterId,
          userId,
          name: "Test Character",
          countryId: "US",
          party: "independent",
        },
      ],
    });
    db.collectionMocks.corporations.find.mockReturnValue({
      project() {
        return this;
      },
      toArray: async () => [],
    });
    db.collectionMocks.centralBanks.find.mockReturnValue({ toArray: async () => [] });
    db.collectionMocks.electedOfficials.find.mockReturnValue({
      project() {
        return this;
      },
      toArray: async () => [],
    });
    db.collectionMocks.countryState.find.mockReturnValue({
      toArray: async () =>
        COUNTRY_ORDER.map((countryId) => ({
          _id: countryId,
          countryId,
          governmentType: "parliamentary",
        })),
    });
    db.collectionMocks.governmentFormations.find.mockReturnValue({
      toArray: async () => [{ _id: "US", countryId: "US", pmCharacterId: characterId }],
    });
    db.collectionMocks.parliamentaryGovernments.find.mockReturnValue({ toArray: async () => [] });

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("loads country and formation data in bulk while preserving the head-of-government role", async () => {
    const { POST } = await import("./route");
    const response = await POST(
      new Request("https://game.test/api/discord-bot/sync-roles", {
        method: "POST",
      })
    );
    const payload = await response.json();

    expect(payload.users[0].details.isHeadOfGovernment).toBe(true);
    expect(db.collectionMocks.countryState.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.countryState.findOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.governmentFormations.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.governmentFormations.findOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.governmentFormations.find.mock.calls[0][0]).toEqual({
      _id: { $in: COUNTRY_ORDER },
    });
    expect(db.collectionMocks.parliamentaryGovernments.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.parliamentaryGovernments.findOne).not.toHaveBeenCalled();
  });

  it("emits one entry per linked user in POST, defaulting to the oldest profile", async () => {
    const firstId = new ObjectId();
    const secondId = new ObjectId();
    db.collectionMocks.users.find.mockReturnValue({
      project() {
        return this;
      },
      toArray: async () => [{ _id: userId, discordId: "discord-two-profiles" }],
    });
    db.collectionMocks.characters.find.mockReturnValue({
      project() {
        return this;
      },
      toArray: async () => [
        {
          _id: secondId,
          userId,
          name: "Second Profile",
          countryId: "UK",
          party: "independent",
          createdAt: new Date("2026-12-20T00:00:00Z"),
        },
        {
          _id: firstId,
          userId,
          name: "First Profile",
          countryId: "US",
          party: "independent",
          createdAt: new Date("2026-12-01T00:00:00Z"),
        },
      ],
    });
    const { POST } = await import("./route");
    const payload = await (
      await POST(new Request("https://game.test/api/discord-bot/sync-roles", { method: "POST" }))
    ).json();
    expect(payload.users).toHaveLength(1);
    expect(payload.users[0].characterName).toBe("First Profile");
    expect(payload.users[0].discordId).toBe("discord-two-profiles");
  });

  it("honors discordRoleCharacterId in GET and POST when it matches an active profile", async () => {
    const firstId = new ObjectId();
    const secondId = new ObjectId();
    const bothChars = [
      {
        _id: firstId,
        userId,
        name: "First Profile",
        countryId: "US",
        party: "independent",
        createdAt: new Date("2026-12-01T00:00:00Z"),
      },
      {
        _id: secondId,
        userId,
        name: "Second Profile",
        countryId: "UK",
        party: "independent",
        createdAt: new Date("2026-12-20T00:00:00Z"),
      },
    ];
    db.collectionMocks.users.find.mockReturnValue({
      project() {
        return this;
      },
      toArray: async () => [
        { _id: userId, discordId: "discord-two-profiles", discordRoleCharacterId: secondId },
      ],
    });
    db.collectionMocks.users.findOne.mockResolvedValue({
      _id: userId,
      discordId: "discord-two-profiles",
      discordRoleCharacterId: secondId,
    });
    db.collectionMocks.characters.find.mockReturnValue({
      project() {
        return this;
      },
      toArray: async () => bothChars,
    });
    db.collectionMocks.centralBanks.findOne.mockResolvedValue(null);
    db.collectionMocks.countryState.findOne.mockResolvedValue({
      _id: "UK",
      countryId: "UK",
      governmentType: "parliamentary",
    });
    db.collectionMocks.governmentFormations.findOne.mockResolvedValue(null);
    db.collectionMocks.parliamentaryGovernments.findOne.mockResolvedValue(null);

    const { GET, POST } = await import("./route");
    const postPayload = await (
      await POST(new Request("https://game.test/api/discord-bot/sync-roles", { method: "POST" }))
    ).json();
    expect(postPayload.users).toHaveLength(1);
    expect(postPayload.users[0].characterName).toBe("Second Profile");

    const getPayload = await (
      await GET(
        new Request("https://game.test/api/discord-bot/sync-roles?discordId=discord-two-profiles")
      )
    ).json();
    expect(getPayload.found).toBe(true);
    expect(getPayload.characterName).toBe("Second Profile");
  });

  it("falls back to the oldest profile when discordRoleCharacterId points to a removed character", async () => {
    const firstId = new ObjectId();
    const secondId = new ObjectId();
    const removedId = new ObjectId();
    db.collectionMocks.users.findOne.mockResolvedValue({
      _id: userId,
      discordId: "discord-two-profiles",
      discordRoleCharacterId: removedId,
    });
    db.collectionMocks.characters.find.mockReturnValue({
      project() {
        return this;
      },
      toArray: async () => [
        {
          _id: secondId,
          userId,
          name: "Second Profile",
          countryId: "UK",
          party: "independent",
          createdAt: new Date("2026-12-20T00:00:00Z"),
        },
        {
          _id: firstId,
          userId,
          name: "First Profile",
          countryId: "US",
          party: "independent",
          createdAt: new Date("2026-12-01T00:00:00Z"),
        },
      ],
    });
    db.collectionMocks.centralBanks.findOne.mockResolvedValue(null);
    db.collectionMocks.countryState.findOne.mockResolvedValue({
      _id: "US",
      countryId: "US",
      governmentType: "presidential",
    });
    db.collectionMocks.electedOfficials.findOne.mockResolvedValue(null);

    const { GET } = await import("./route");
    const getPayload = await (
      await GET(
        new Request("https://game.test/api/discord-bot/sync-roles?discordId=discord-two-profiles")
      )
    ).json();
    expect(getPayload.found).toBe(true);
    expect(getPayload.characterName).toBe("First Profile");
  });
});
