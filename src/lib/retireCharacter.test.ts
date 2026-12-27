import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Character } from "@/lib/db/types/character";
import type { RetiredCharacter } from "@/lib/db/types/retiredCharacter";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";

vi.mock("@/lib/analytics/officeTransitionAnalytics", () => ({
  captureOfficeTransition: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/savings/closeCharacterSavings", () => ({
  closeCharacterSavings: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/corporations/cleanupShareMarketActivity", () => ({
  cleanupShareMarketActivityForCharacters: vi
    .fn()
    .mockResolvedValue({ ordersCancelled: 1, listingsCancelled: 1, offersCancelled: 1 }),
  cleanupShareMarketActivityForCorporations: vi
    .fn()
    .mockResolvedValue({ ordersCancelled: 2, listingsCancelled: 2, offersCancelled: 2 }),
}));

vi.mock("@/lib/corporations/releaseCharacterHeldSharesToFloat", () => ({
  releaseCharacterHeldSharesToFloat: vi
    .fn()
    .mockResolvedValue({ sharesReleased: 100, positionsReleased: 1 }),
}));

vi.mock("@/lib/corporations/releaseHeldSharesToFloat", () => ({
  releaseCorporationHeldSharesToFloat: vi
    .fn()
    .mockResolvedValue({ sharesReleased: 250, corpsShareholderCleared: 1 }),
}));

vi.mock("@/lib/corporations/releaseCharacterHeldBondsToFloat", () => ({
  releaseCharacterHeldBondsToFloat: vi
    .fn()
    .mockResolvedValue({ unitsReleased: 0, bondsCleared: 0 }),
}));

vi.mock("@/lib/indexFunds/releaseCharacterHeldPositionsToFloat", () => ({
  releaseCharacterHeldIndexFundPositionsToFloat: vi
    .fn()
    .mockResolvedValue({ unitsReleased: 0, positionsReleased: 0 }),
}));

const charId = new ObjectId();
const userId = new ObjectId();

function makeCharacter(overrides: Partial<Character> = {}): Character {
  return {
    _id: charId,
    userId,
    countryId: "US",
    name: "Test Politician",
    homeState: "CA",
    politicalInfluence: 42,
    nationalInfluence: 10,
    favorability: 65,
    infamy: 3,
    funds: 5000,
    cashOnHand: 1200,
    actions: 3,
    donorBaseLevel: 2,
    policies: { economic: 0.4, social: -0.2 },
    party: "1",
    currentOffice: { type: "senate", state: "CA", senateClass: 1 },
    careerHistory: [
      {
        type: "elected",
        office: { type: "house", state: "CA", seatsHeld: 1 },
        officeLabel: "US House (CA)",
        date: new Date("2024-01-01"),
      },
      {
        type: "elected",
        office: { type: "senate", state: "CA", senateClass: 1 },
        officeLabel: "US Senate (CA)",
        date: new Date("2025-01-01"),
      },
    ],
    demographics: { race: "white", gender: "male", education: "college", wealth: "middle" },
    bio: "A test politician.",
    avatarUrl: "/avatar.png",
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2025-06-01"),
    ...overrides,
  } as Character;
}

describe("retireCharacter", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();

    db.collection("characterAchievements").countDocuments.mockResolvedValue(5);
    db.collection("elections").find.mockReturnValue({
      project: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
      }),
    });
    db.collection("corporations").find.mockImplementation((filter: Record<string, unknown>) => {
      if ("ceoId" in filter) {
        return {
          toArray: vi.fn().mockResolvedValue([{ _id: new ObjectId() }, { _id: new ObjectId() }]),
        };
      }
      return {
        toArray: vi.fn().mockResolvedValue([]),
      };
    });
  });

  it("captures actual retired office departures once for each held post", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 42 });
    db.collection("electedOfficials").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ officeType: "senate", countryId: "US", party: "1" }]),
    });
    db.collection("cabinetMembers").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ countryId: "US", party: "1" }]),
    });
    db.collection("centralBanks").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ countryId: "US" }]),
    });

    await retireCharacter(db as unknown as Db, makeCharacter(), userId, "player_deleted");

    const transitions = vi.mocked(captureOfficeTransition).mock.calls.map(([input]) => input);
    expect(transitions.map((input) => input.officeType)).toEqual([
      "senate",
      "usCabinet",
      "centralBankChair",
      "ceo",
      "ceo",
    ]);
    for (const transition of transitions) {
      expect(transition).toEqual(
        expect.objectContaining({
          transitionType: "left",
          selectionMethod: "resignation",
          nationId: "US",
          turn: 42,
        })
      );
    }
    expect(db.collection("characters").deleteOne.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(captureOfficeTransition).mock.invocationCallOrder[0]!
    );
  });

  it("does not capture office departures when the character was already deleted", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    db.collection("characters").deleteOne.mockResolvedValue({ deletedCount: 0 });

    await retireCharacter(db as unknown as Db, makeCharacter(), userId, "player_deleted");

    expect(db.collection("users").updateOne).not.toHaveBeenCalled();
    expect(captureOfficeTransition).not.toHaveBeenCalled();
  });

  it("contains office telemetry failure after an administrative retirement", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    vi.mocked(captureOfficeTransition).mockRejectedValue(new Error("Telemetry unavailable"));

    await expect(
      retireCharacter(db as unknown as Db, makeCharacter(), userId, "admin_action")
    ).resolves.toBeUndefined();

    expect(captureOfficeTransition).toHaveBeenCalledWith(
      expect.objectContaining({
        transitionType: "lost",
        selectionMethod: "removal",
      })
    );
    vi.mocked(captureOfficeTransition).mockResolvedValue(undefined);
  });

  it("continues retirement when projected telemetry reads fail", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    db.collection("gameState").findOne.mockImplementation(
      async (_filter: unknown, options?: { projection?: { currentTurn?: number } }) => {
        if (options?.projection?.currentTurn) throw new Error("Telemetry read unavailable");
        return { _id: "current", preset: "2019-default" };
      }
    );

    await expect(
      retireCharacter(db as unknown as Db, makeCharacter(), userId, "player_deleted")
    ).resolves.toBeUndefined();

    expect(db.collection("characters").deleteOne).toHaveBeenCalled();
    expect(captureOfficeTransition).not.toHaveBeenCalled();
  });

  it("preserves the character when savings closure cannot finish", async () => {
    const { closeCharacterSavings } = await import("@/lib/savings/closeCharacterSavings");
    vi.mocked(closeCharacterSavings).mockRejectedValueOnce(new Error("Savings closure unfinished"));
    const { retireCharacter } = await import("./retireCharacter");
    await expect(
      retireCharacter(db as unknown as Db, makeCharacter(), userId, "player_deleted")
    ).rejects.toThrow("Savings closure unfinished");
    expect(db.collection("characters").deleteOne).not.toHaveBeenCalled();
    expect(db.collection("retiredCharacters").insertOne).not.toHaveBeenCalled();
  });

  it("creates a retirement snapshot with correct data", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    const character = makeCharacter();

    await retireCharacter(db as unknown as Db, character, userId, "player_deleted");

    const insertCall = db.collection("retiredCharacters").insertOne.mock.calls[0]![0] as Omit<
      RetiredCharacter,
      "_id"
    >;

    expect(insertCall.userId).toEqual(userId);
    expect(insertCall.characterId).toEqual(charId);
    expect(insertCall.reason).toBe("player_deleted");
    expect(insertCall.snapshot.name).toBe("Test Politician");
    expect(insertCall.snapshot.stats.cashOnHand).toBe(1200);
    expect(insertCall.snapshot.achievementCount).toBe(5);
    expect(insertCall.snapshot.highestOffice).toBe("US Senate (CA)");
  });

  it("cancels market activity and releases personal plus CEO-corporation holdings", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    const { cleanupShareMarketActivityForCharacters, cleanupShareMarketActivityForCorporations } =
      await import("@/lib/corporations/cleanupShareMarketActivity");
    const { releaseCharacterHeldSharesToFloat } =
      await import("@/lib/corporations/releaseCharacterHeldSharesToFloat");
    const { releaseCorporationHeldSharesToFloat } =
      await import("@/lib/corporations/releaseHeldSharesToFloat");

    const character = makeCharacter();
    await retireCharacter(db as unknown as Db, character, userId, "player_deleted");

    expect(cleanupShareMarketActivityForCharacters).toHaveBeenCalledWith(
      db,
      [charId],
      expect.any(Date),
      true
    );
    expect(cleanupShareMarketActivityForCorporations).toHaveBeenCalledWith(
      db,
      expect.arrayContaining([expect.any(ObjectId)]),
      expect.any(Date),
      true
    );
    expect(releaseCharacterHeldSharesToFloat).toHaveBeenCalledWith(db, [charId], expect.any(Date));
    expect(releaseCorporationHeldSharesToFloat).toHaveBeenCalledTimes(2);
  });

  it("also releases held bonds and index-fund positions (previously an orphaning bug — never released)", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    const { releaseCharacterHeldBondsToFloat } =
      await import("@/lib/corporations/releaseCharacterHeldBondsToFloat");
    const { releaseCharacterHeldIndexFundPositionsToFloat } =
      await import("@/lib/indexFunds/releaseCharacterHeldPositionsToFloat");

    const character = makeCharacter();
    await retireCharacter(db as unknown as Db, character, userId, "player_deleted");

    expect(releaseCharacterHeldBondsToFloat).toHaveBeenCalledWith(db, [charId], expect.any(Date));
    expect(releaseCharacterHeldIndexFundPositionsToFloat).toHaveBeenCalledWith(db, [charId]);
  });

  it("captures held share/bond/index-fund value into the snapshot before release", async () => {
    const { retireCharacter } = await import("./retireCharacter");

    const corpId = new ObjectId();
    const bondId = new ObjectId();
    const fundId = new ObjectId();

    db.collection("corporations").find.mockImplementation((filter: Record<string, unknown>) => {
      if ("ceoId" in filter) {
        return { toArray: vi.fn().mockResolvedValue([]) };
      }
      // "shareholders.characterId" in filter
      return {
        toArray: vi.fn().mockResolvedValue([
          {
            _id: corpId,
            shareholders: [{ characterId: charId, shares: 100 }],
            sharePrice: 50,
            // No liquidCurrencyCode -> pre-forex, sharePrice already ₳.
          },
        ]),
      };
    });
    db.collection("bonds").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: bondId,
          holders: [{ characterId: charId, units: 10 }],
          marketPrice: 1,
        },
      ]),
    });
    db.collection("indexFundPositions").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ fundId, characterId: charId, units: 20 }]),
    });
    db.collection("indexFunds").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: fundId, quotedNav: 15 }]),
    });

    const character = makeCharacter();
    await retireCharacter(db as unknown as Db, character, userId, "player_deleted");

    const insertCall = db.collection("retiredCharacters").insertOne.mock.calls[0]![0] as Omit<
      RetiredCharacter,
      "_id"
    >;

    // shares: 100 * $50 = 5000 (pre-forex, no conversion)
    // bonds: 10 * $1000 face * 1.0 market = 10000 (no currencyCode, no conversion)
    // indexFunds: 20 * 15 NAV (already anchor) = 300
    expect(insertCall.snapshot.stats.shareValueAnchor).toBe(5000);
    expect(insertCall.snapshot.stats.bondValueAnchor).toBe(10000);
    expect(insertCall.snapshot.stats.indexFundValueAnchor).toBe(300);
  });

  it("withdraws open cabinet, court and central bank nominations naming the character", async () => {
    const { retireCharacter } = await import("./retireCharacter");

    await retireCharacter(db as unknown as Db, makeCharacter(), userId, "player_deleted");

    for (const name of ["cabinetNominations", "scotusNominations", "fomcNominations"]) {
      expect(db.collection(name).updateMany).toHaveBeenCalledWith(
        {
          nomineeCharacterId: charId,
          status: { $in: ["proposed", "active", "awaiting_choice"] },
        },
        { $set: { status: "withdrawn", updatedAt: expect.any(Date) } }
      );
    }
  });

  it("vacates CEO seats after cleanup", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    const character = makeCharacter();

    await retireCharacter(db as unknown as Db, character, userId, "player_deleted");

    expect(db.collection("corporations").updateMany).toHaveBeenCalledWith(
      { ceoId: charId, userId },
      { $unset: { userId: "" }, $set: { updatedAt: expect.any(Date) } }
    );
    expect(db.collection("corporations").updateMany).toHaveBeenCalledWith(
      {
        "caretakerCeo.underlyingCharacterId": charId,
        "caretakerCeo.underlyingUserId": userId,
        userId,
      },
      { $unset: { userId: "", caretakerCeo: "" }, $set: { updatedAt: expect.any(Date) } }
    );
    expect(db.collection("corporations").updateMany).toHaveBeenCalledWith(
      { ceoId: charId },
      { $set: { ceoId: null, ceoVacant: true, updatedAt: expect.any(Date) } }
    );
  });

  it("clears state-party leadership seats, not just national ones (ticket #0860)", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    const character = makeCharacter();

    await retireCharacter(db as unknown as Db, character, userId, "player_deleted");

    const statePartyOrgUpdateMany = db.collection("statePartyOrg").updateMany;
    expect(statePartyOrgUpdateMany).toHaveBeenCalledWith(
      { chairId: charId },
      { $set: { chairId: null, updatedAt: expect.any(Date) } }
    );
    expect(statePartyOrgUpdateMany).toHaveBeenCalledWith(
      { viceChairId: charId },
      { $set: { viceChairId: null, updatedAt: expect.any(Date) } }
    );
    expect(statePartyOrgUpdateMany).toHaveBeenCalledWith(
      { treasurerId: charId },
      { $set: { treasurerId: null, updatedAt: expect.any(Date) } }
    );
    expect(statePartyOrgUpdateMany).toHaveBeenCalledWith(
      { campaignerId: charId },
      { $set: { campaignerId: null, updatedAt: expect.any(Date) } }
    );
  });

  it("updates the user record and records lastRetiredAt for player retirement", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    const character = makeCharacter();

    await retireCharacter(db as unknown as Db, character, userId, "player_deleted");

    expect(db.collection("users").updateOne).toHaveBeenCalledWith(
      { _id: userId },
      {
        $set: {
          hasCompletedSetup: false,
          activeCharacterId: null,
          lastRetiredAt: expect.any(Date),
        },
        $inc: { activeCharacterCount: -1 },
      }
    );
  });

  it("does not touch politicalParties for independents", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    const character = makeCharacter({ party: "independent" });

    await retireCharacter(db as unknown as Db, character, userId, "admin_action");

    expect(db.collectionMocks["politicalParties"]).toBeUndefined();
  });

  it("auto-rejects charter signatures and transitions to founder-replacement when character is a founder", async () => {
    const { retireCharacter } = await import("./retireCharacter");
    const character = makeCharacter();

    const charterId = new ObjectId();
    const charterCursor = {
      toArray: vi.fn().mockResolvedValue([{ _id: charterId }]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    };
    db.collection("partyCharters").find.mockReturnValue(charterCursor);

    await retireCharacter(db as unknown as Db, character, userId, "player_deleted");

    expect(db.collection("partyCharters").find).toHaveBeenCalledWith({
      foundersCharacterIds: charId,
      status: { $in: ["draft", "pending-signatures", "founder-replacement"] },
    });
    expect(db.collection("partyCharters").updateOne).toHaveBeenCalledWith(
      {
        _id: charterId,
        "signatures.characterId": charId,
        "signatures.rejectedAt": { $exists: false },
      },
      {
        $set: expect.objectContaining({
          "signatures.$.rejectedAt": expect.any(Date),
          "signatures.$.rejectionReason": "Founder character deleted",
          status: "founder-replacement",
        }),
      }
    );
  });
});
