import { describe, expect, it, beforeEach, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { AuthUserWithCharacter } from "@/lib/auth";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Campaign } from "@/lib/db/types/campaign";
import type { Character } from "@/lib/db/types/character";
import type { Election } from "@/lib/db/types/election";

// getCampaignDetail reads game time via getGameTime to detect the general-phase
// upgrade surcharge; stub it (keep real hasGameTimePassed for the Date fallback).
// currentTurn=5 leaves bound-less elections in the primary phase (no surcharge).
vi.mock("@/lib/time/gameTime", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/time/gameTime")>()),
  getGameTime: vi.fn().mockResolvedValue({
    currentTurn: 5,
    effectiveNow: new Date(),
    lastTurnProcessed: new Date(),
    isActive: true,
    pausedAt: null,
    startingYear: 2019,
  }),
}));

import { getCampaignDetail, getViewerCampaigns } from "./campaignQueries";
import { ERA_PRICE_LEVEL } from "../rules/priceLevel";

let db: MockDb;

beforeEach(() => {
  db = createMockDb();
});

describe("getViewerCampaigns", () => {
  it("finds a user's campaign when the candidate is an inactive owned profile", async () => {
    const userId = new ObjectId();
    const activeCharacterId = new ObjectId();
    const inactiveCandidateId = new ObjectId();
    const campaignId = new ObjectId();
    const electionId = new ObjectId();

    const user: AuthUserWithCharacter = {
      userId: userId.toString(),
      username: "tester",
      email: "test@example.com",
      role: "user",
      hasCharacter: true,
      character: {
        _id: activeCharacterId,
        userId,
        name: "Active Profile",
        countryId: "US",
        party: "1",
      } as Character,
    };

    db.collection("characters");
    db.collection("campaigns");
    db.collection("elections");

    db.collectionMocks["characters"]!.find.mockReturnValue({
      toArray: async () => [{ _id: activeCharacterId }, { _id: inactiveCandidateId }],
    } as never);

    db.collectionMocks["campaigns"]!.findOne.mockImplementation(async (query) => {
      if ("$or" in (query as Record<string, unknown>)) {
        return {
          _id: campaignId,
          electionId,
          candidateId: inactiveCandidateId,
          candidateIsNPP: false,
        } as Campaign;
      }
      return null;
    });

    db.collectionMocks["elections"]!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: electionId,
          countryId: "US",
          electionType: "president",
        } as Election,
      ],
    } as never);

    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: inactiveCandidateId,
      name: "Inactive Candidate",
    });

    const result = await getViewerCampaigns(db as never, user);

    expect(result.myCampaign).toEqual({
      id: campaignId.toString(),
      candidateName: "Inactive Candidate",
      electionType: "president",
    });
  });

  it("finds the same-country party campaign instead of dropping it on sequentialId collisions", async () => {
    const userId = new ObjectId();
    const activeCharacterId = new ObjectId();
    const myCampaignId = new ObjectId();
    const foreignCampaignId = new ObjectId();
    const sameCountryCampaignId = new ObjectId();
    const myElectionId = new ObjectId();
    const foreignElectionId = new ObjectId();
    const sameCountryElectionId = new ObjectId();

    const user: AuthUserWithCharacter = {
      userId: userId.toString(),
      username: "tester",
      email: "test@example.com",
      role: "user",
      hasCharacter: true,
      character: {
        _id: activeCharacterId,
        userId,
        name: "Active Profile",
        countryId: "US",
        party: "6",
      } as Character,
    };

    db.collection("characters");
    db.collection("campaigns");
    db.collection("elections");

    db.collectionMocks["characters"]!.find.mockReturnValue({
      toArray: async () => [{ _id: activeCharacterId }],
    } as never);

    db.collectionMocks["campaigns"]!.findOne.mockImplementation(async (query) => {
      const record = query as Record<string, unknown>;
      if ("$or" in record) {
        return {
          _id: myCampaignId,
          electionId: myElectionId,
          candidateId: activeCharacterId,
          candidateIsNPP: false,
        } as Campaign;
      }
      if (record.party === "6" && "electionId" in record) {
        return {
          _id: sameCountryCampaignId,
          electionId: sameCountryElectionId,
          candidateId: new ObjectId(),
          candidateIsNPP: false,
        } as Campaign;
      }
      if (record.party === "6") {
        return {
          _id: foreignCampaignId,
          electionId: foreignElectionId,
          candidateId: new ObjectId(),
          candidateIsNPP: false,
        } as Campaign;
      }
      return null;
    });

    db.collectionMocks["elections"]!.find.mockImplementation((query) => {
      const record = query as Record<string, unknown>;
      if ("countryId" in record) {
        return {
          toArray: async () => [
            { _id: sameCountryElectionId, countryId: "US", electionType: "president" } as Election,
          ],
        } as never;
      }
      return {
        toArray: async () => [
          { _id: myElectionId, countryId: "US", electionType: "president" } as Election,
          { _id: sameCountryElectionId, countryId: "US", electionType: "president" } as Election,
        ],
      } as never;
    });

    db.collectionMocks["characters"]!.findOne.mockResolvedValue({ name: "Candidate" });

    const result = await getViewerCampaigns(db as never, user);

    expect(result.partyCampaign).toEqual({
      id: sameCountryCampaignId.toString(),
      candidateName: "Candidate",
      electionType: "president",
    });
  });
});

/**
 * An owner-access campaign with no endorsements wired up. Each test then mocks
 * the endorsement reads it cares about, so the fixture states the campaign once
 * rather than per assertion.
 */
async function setUpOwnedCampaign() {
  const userId = new ObjectId();
  const activeCharacterId = new ObjectId();
  const inactiveCandidateId = new ObjectId();
  const campaignId = new ObjectId();
  const electionId = new ObjectId();
  const candidateRowId = new ObjectId();

  const user: AuthUserWithCharacter = {
    userId: userId.toString(),
    username: "tester",
    email: "test@example.com",
    role: "user",
    hasCharacter: true,
    character: {
      _id: activeCharacterId,
      userId,
      name: "Active Profile",
      countryId: "US",
      party: "1",
    } as Character,
  };

  const campaign = {
    _id: campaignId,
    electionId,
    candidateId: inactiveCandidateId,
    candidateIsNPP: false,
    party: "1",
    managerId: null,
    managerCharacterId: null,
    funds: 125000,
    actions: 22,
    fundraisingLevel: 2,
    oppositionResearchLevel: 1,
    groundGameLevel: 0,
    mediaSpendingLevel: 0,
    oppositionTargetId: null,
    oppositionTargetName: null,
    oppositionResearchCooldownUntil: null,
    donationLog: [],
    publicFogOfWar: {
      fundraisingLevel: 1,
      oppositionResearchLevel: 0,
      groundGameLevel: 0,
      mediaSpendingLevel: 0,
      lastUpdated: new Date("2026-05-01T00:00:00Z"),
    },
    partyFogOfWar: {
      fundraisingLevel: 2,
      oppositionResearchLevel: 1,
      groundGameLevel: 0,
      mediaSpendingLevel: 0,
      lastUpdated: new Date("2026-05-01T00:00:00Z"),
    },
    activityHistory: [],
    totalFundsGenerated: 0,
    totalFundsSpent: 0,
    totalActionsGenerated: 0,
    totalActionsSpent: 0,
    campaignStrength: 7,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Campaign;

  db.collection("campaigns");
  db.collection("characters");
  db.collection("elections");
  db.collection("electionCandidates");
  db.collection("nppEndorsements");
  db.collection("playerEndorsements");
  db.collection("politicalParties");

  // playerEndorsements join on the electionCandidates row id, not the character
  // identity id (ticket #868), so the row has to exist for player endorsements
  // to resolve at all.
  db.collectionMocks["electionCandidates"]!.find.mockReturnValue({
    toArray: vi
      .fn()
      .mockResolvedValue([
        { _id: candidateRowId, electionId, characterId: inactiveCandidateId, status: "active" },
      ]),
  });

  db.collectionMocks["campaigns"]!.findOne.mockResolvedValue(campaign);
  db.collectionMocks["characters"]!.findOne.mockImplementation(async (query) => {
    const record = query as Record<string, unknown>;
    if (
      record._id instanceof ObjectId &&
      record._id.equals(inactiveCandidateId) &&
      !record.userId
    ) {
      return { _id: inactiveCandidateId, name: "Inactive Candidate" };
    }
    if (
      record._id instanceof ObjectId &&
      record._id.equals(inactiveCandidateId) &&
      record.userId instanceof ObjectId &&
      record.userId.equals(userId)
    ) {
      return { _id: inactiveCandidateId };
    }
    return null;
  });
  db.collectionMocks["elections"]!.findOne.mockResolvedValue({
    _id: electionId,
    countryId: "US",
    state: "US",
    electionType: "president",
    cycle: 2028,
    senateClass: null,
    status: "active",
  });
  db.collectionMocks["nppEndorsements"]!.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([]),
  });
  db.collectionMocks["playerEndorsements"]!.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([]),
  });
  db.collectionMocks["politicalParties"]!.findOne.mockResolvedValue(null);

  return { db, campaignId, user };
}

describe("getCampaignDetail", () => {
  it("shows the latest settled media order in treasury currency to the campaign owner", async () => {
    const { db, campaignId, user } = await setUpOwnedCampaign();
    db.collection("bankMoneyMoves");
    const readReceipt = db.collectionMocks["bankMoneyMoves"]!.findOne;
    readReceipt.mockResolvedValue({
      politicalMediaOrder: {
        identity: {
          createdTurn: 3,
          requestedAnchor: 100,
          payer: { amountLocal: 125, localPerAnchor: 1.25, currencyCode: "CAD" },
          details: { effect: { kind: "favorability", amount: 2 } },
        },
        settlementPlan: { deliveredAnchor: 30, sellers: [{ amountAnchor: 30 }] },
        effectApplied: true,
      },
    });

    const detail = await getCampaignDetail(db as never, campaignId, user);

    expect(readReceipt).toHaveBeenCalledWith(
      {
        _id: { $regex: `^political-media-order:campaign-media-${campaignId.toHexString()}-` },
        "politicalMediaOrder.status": "settled",
        "politicalMediaOrder.identity.source": "campaign_maintenance",
      },
      { sort: { "politicalMediaOrder.identity.createdTurn": -1 } }
    );
    expect(detail.mediaSpendingReceipt).toEqual({
      orderTurn: 3,
      currencyCode: "CAD",
      requested: 125,
      paid: 37.5,
      refunded: 87.5,
      fillRatio: 0.3,
      fallback: false,
      favorabilityPoints: 0.6,
    });
  });

  it("returns owner access and exact values for a user who owns the inactive candidate profile", async () => {
    const userId = new ObjectId();
    const activeCharacterId = new ObjectId();
    const inactiveCandidateId = new ObjectId();
    const campaignId = new ObjectId();
    const electionId = new ObjectId();

    const user: AuthUserWithCharacter = {
      userId: userId.toString(),
      username: "tester",
      email: "test@example.com",
      role: "user",
      hasCharacter: true,
      character: {
        _id: activeCharacterId,
        userId,
        name: "Active Profile",
        countryId: "US",
        party: "1",
      } as Character,
    };

    const campaign = {
      _id: campaignId,
      electionId,
      candidateId: inactiveCandidateId,
      candidateIsNPP: false,
      party: "1",
      managerId: null,
      managerCharacterId: null,
      funds: 125000,
      actions: 22,
      fundraisingLevel: 2,
      oppositionResearchLevel: 1,
      groundGameLevel: 0,
      mediaSpendingLevel: 0,
      oppositionTargetId: null,
      oppositionTargetName: null,
      oppositionResearchCooldownUntil: null,
      donationLog: [],
      publicFogOfWar: {
        fundraisingLevel: 1,
        oppositionResearchLevel: 0,
        groundGameLevel: 0,
        mediaSpendingLevel: 0,
        lastUpdated: new Date("2026-05-01T00:00:00Z"),
      },
      partyFogOfWar: {
        fundraisingLevel: 2,
        oppositionResearchLevel: 1,
        groundGameLevel: 0,
        mediaSpendingLevel: 0,
        lastUpdated: new Date("2026-05-01T00:00:00Z"),
      },
      activityHistory: [],
      totalFundsGenerated: 0,
      totalFundsSpent: 0,
      totalActionsGenerated: 0,
      totalActionsSpent: 0,
      campaignStrength: 7,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as Campaign;

    db.collection("campaigns");
    db.collection("characters");
    db.collection("elections");
    db.collection("nppEndorsements");
    db.collection("playerEndorsements");
    db.collection("politicalParties");

    db.collectionMocks["campaigns"]!.findOne.mockResolvedValue(campaign);
    db.collectionMocks["characters"]!.findOne.mockImplementation(async (query) => {
      const record = query as Record<string, unknown>;
      if (
        record._id instanceof ObjectId &&
        record._id.equals(inactiveCandidateId) &&
        !record.userId
      ) {
        return { _id: inactiveCandidateId, name: "Inactive Candidate" };
      }
      if (
        record._id instanceof ObjectId &&
        record._id.equals(inactiveCandidateId) &&
        record.userId instanceof ObjectId &&
        record.userId.equals(userId)
      ) {
        return { _id: inactiveCandidateId };
      }
      return null;
    });
    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: electionId,
      countryId: "US",
      state: "US",
      electionType: "president",
      cycle: 2028,
      senateClass: null,
      status: "active",
    });
    db.collectionMocks["nppEndorsements"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks["playerEndorsements"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks["politicalParties"]!.findOne.mockResolvedValue(null);

    const detail = await getCampaignDetail(db as never, campaignId, user);

    expect(detail.accessLevel).toBe("owner");
    expect(detail.funds).toBe(125000);
    expect(detail.actions).toBe(22);
    expect(detail.levels.fundraising).toBe(2);
  });

  it("returns the current presidential ruleset's campaign-strength cap", async () => {
    const { db, campaignId, user } = await setUpOwnedCampaign();
    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: new ObjectId(),
      countryId: "US",
      state: "US",
      electionType: "president",
      cycle: 2028,
      senateClass: null,
      status: "active",
      rulesetVersion: 3,
    });

    const detail = await getCampaignDetail(db as never, campaignId, user);

    expect(detail.campaignStrengthMaxBonus).toBe(0.25);
  });

  it("lists active player and NPP endorsers, newest first", async () => {
    const { db, campaignId, user } = await setUpOwnedCampaign();

    db.collectionMocks["nppEndorsements"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { nppName: "Aisha O'Connor", createdAt: new Date("2026-05-02T00:00:00Z") },
        { nppName: "Carol Martin", createdAt: new Date("2026-05-05T00:00:00Z") },
      ]),
    });
    db.collectionMocks["playerEndorsements"]!.find.mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { characterName: "Richard Nixon", createdAt: new Date("2026-05-04T00:00:00Z") },
        ]),
    });

    const detail = await getCampaignDetail(db as never, campaignId, user);

    expect(detail.endorsements).toEqual([
      { kind: "npp", name: "Carol Martin", since: "2026-05-05T00:00:00.000Z" },
      { kind: "player", name: "Richard Nixon", since: "2026-05-04T00:00:00.000Z" },
      { kind: "npp", name: "Aisha O'Connor", since: "2026-05-02T00:00:00.000Z" },
    ]);
    // The count the action panel reports is derived from the same rows this
    // tab lists, so the list and the number beside it cannot disagree.
    expect(detail.budget!.actions.endorsementCount).toBe(3);
  });

  it("applies the general-phase surcharge to nextUpgradeCosts so the UI matches the gate", async () => {
    const userId = new ObjectId();
    const candidateId = new ObjectId();
    const campaignId = new ObjectId();
    const electionId = new ObjectId();

    const user: AuthUserWithCharacter = {
      userId: userId.toString(),
      username: "tester",
      email: "test@example.com",
      role: "user",
      hasCharacter: true,
      character: {
        _id: candidateId,
        userId,
        name: "Nominee",
        countryId: "US",
        party: "1",
      } as Character,
    };

    const campaign = {
      _id: campaignId,
      electionId,
      candidateId,
      candidateIsNPP: false,
      party: "1",
      managerId: null,
      managerCharacterId: null,
      funds: 1_000_000,
      actions: 100,
      fundraisingLevel: 0, // next = L1: base $50k funds, 10 actions
      oppositionResearchLevel: 0,
      groundGameLevel: 0,
      mediaSpendingLevel: 0,
      oppositionTargetId: null,
      oppositionTargetName: null,
      oppositionResearchCooldownUntil: null,
      donationLog: [],
      publicFogOfWar: {
        fundraisingLevel: 0,
        oppositionResearchLevel: 0,
        groundGameLevel: 0,
        mediaSpendingLevel: 0,
        lastUpdated: new Date("2026-05-01T00:00:00Z"),
      },
      partyFogOfWar: {
        fundraisingLevel: 0,
        oppositionResearchLevel: 0,
        groundGameLevel: 0,
        mediaSpendingLevel: 0,
        lastUpdated: new Date("2026-05-01T00:00:00Z"),
      },
      activityHistory: [],
      totalFundsGenerated: 0,
      totalFundsSpent: 0,
      totalActionsGenerated: 0,
      totalActionsSpent: 0,
      campaignStrength: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as Campaign;

    db.collection("campaigns");
    db.collection("characters");
    db.collection("elections");
    db.collection("nppEndorsements");
    db.collection("playerEndorsements");
    db.collection("politicalParties");
    db.collection("electionCandidates");
    db.collection("exchangeRates");

    db.collectionMocks["campaigns"]!.findOne.mockResolvedValue(campaign);
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: candidateId,
      name: "Nominee",
    });
    // General phase: primary closed (turn 5 >= 3), election not ended (5 < 10).
    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: electionId,
      countryId: "US",
      state: "US",
      electionType: "president",
      cycle: 2028,
      senateClass: null,
      status: "active",
      primaryEndTurn: 3,
      endTurn: 10,
    });
    db.collectionMocks["nppEndorsements"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks["playerEndorsements"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks["politicalParties"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["electionCandidates"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["exchangeRates"]!.findOne.mockResolvedValue(null); // rate 1.0

    const detail = await getCampaignDetail(db as never, campaignId, user);

    // L1 fundraising base = $50k / 10 actions; general phase surcharges both ×1.5.
    expect(detail.nextUpgradeCosts?.fundraising?.funds).toBe(75_000);
    expect(detail.nextUpgradeCosts?.fundraising?.actions).toBe(15);
  });

  /** Minimal owner-nominee campaign fixture, president race. `candidateId` is
   *  the authenticated character so the nominee fast-path grants owner access. */
  function ownerPresidentCampaign(
    candidateId: ObjectId,
    electionId: ObjectId,
    campaignId: ObjectId
  ) {
    return {
      _id: campaignId,
      electionId,
      candidateId,
      candidateIsNPP: false,
      party: "1",
      managerId: null,
      managerCharacterId: null,
      funds: 500_000,
      actions: 40,
      fundraisingLevel: 1,
      oppositionResearchLevel: 0,
      groundGameLevel: 0,
      mediaSpendingLevel: 0,
      oppositionTargetId: null,
      oppositionTargetName: null,
      oppositionResearchCooldownUntil: null,
      donationLog: [],
      publicFogOfWar: {
        fundraisingLevel: 0,
        oppositionResearchLevel: 0,
        groundGameLevel: 0,
        mediaSpendingLevel: 0,
        lastUpdated: new Date("2026-05-01T00:00:00Z"),
      },
      partyFogOfWar: {
        fundraisingLevel: 0,
        oppositionResearchLevel: 0,
        groundGameLevel: 0,
        mediaSpendingLevel: 0,
        lastUpdated: new Date("2026-05-01T00:00:00Z"),
      },
      activityHistory: [],
      totalFundsGenerated: 0,
      totalFundsSpent: 0,
      totalActionsGenerated: 0,
      totalActionsSpent: 0,
      campaignStrength: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as unknown as Campaign;
  }

  function nomineeUser(candidateId: ObjectId, userId: ObjectId): AuthUserWithCharacter {
    return {
      userId: userId.toString(),
      username: "tester",
      email: "test@example.com",
      role: "user",
      hasCharacter: true,
      character: {
        _id: candidateId,
        userId,
        name: "Nominee",
        countryId: "US",
        party: "1",
      } as Character,
    };
  }

  function registerCampaignCollections() {
    db.collection("campaigns");
    db.collection("characters");
    db.collection("elections");
    db.collection("nppEndorsements");
    db.collection("playerEndorsements");
    db.collection("politicalParties");
    db.collection("electionCandidates");
    db.collection("electionVoteTallies");
    db.collection("gameState");
    db.collection("states");
    db.collection("gameConfig");
    db.collectionMocks["nppEndorsements"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks["playerEndorsements"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks["politicalParties"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["gameState"]!.findOne.mockResolvedValue({
      _id: "current",
      preset: undefined,
    });
  }

  it.each([
    { manager: true, vp: true, archived: false, suspended: false, allowed: true },
    { manager: false, vp: true, archived: false, suspended: false, allowed: false },
    { manager: true, vp: false, archived: false, suspended: false, allowed: true },
    { manager: true, vp: true, archived: true, suspended: false, allowed: false },
    { manager: true, vp: true, archived: false, suspended: true, allowed: false },
  ])(
    "returns management permission $allowed for $manager/$vp/$archived/$suspended",
    async ({ manager, vp, archived, suspended, allowed }) => {
      const [candidateId, electionId, campaignId, viewerId, userId, rowId] = Array.from(
        { length: 6 },
        () => new ObjectId()
      );
      const campaign = ownerPresidentCampaign(candidateId, electionId, campaignId);
      campaign.status = archived ? "archived" : "active";
      campaign.managers = manager
        ? [{ userId, characterId: viewerId, appointedAt: new Date() }]
        : [];
      const candidateRow = {
        _id: rowId,
        characterId: candidateId,
        electionId,
        status: "active",
        runningMateId: vp ? viewerId : undefined,
        campaignSuspended: suspended,
      };
      registerCampaignCollections();
      db.collection("campaigns").findOne.mockResolvedValue(campaign);
      db.collection("characters").findOne.mockImplementation(async (filter) => {
        const query = filter as { _id?: ObjectId; userId?: ObjectId };
        if (query.userId) return null;
        if (query._id?.equals(candidateId)) return { _id: candidateId, name: "Nominee" };
        if (query._id?.equals(viewerId)) return { _id: viewerId, name: "Viewer" };
        return null;
      });
      db.collection("elections").findOne.mockResolvedValue({
        _id: electionId,
        countryId: "US",
        state: "US",
        electionType: "president",
        status: "active",
        primaryEndTurn: 4,
        endTurn: 12,
      });
      db.collection("electionCandidates").findOne.mockResolvedValue(candidateRow);
      db.collection("electionCandidates").find.mockReturnValue({
        toArray: async () => [candidateRow],
      } as never);

      const detail = await getCampaignDetail(
        db as never,
        campaignId,
        nomineeUser(viewerId, userId)
      );
      expect(detail).toMatchObject({
        accessLevel: "owner",
        isRunningMate: vp,
        canManageCampaign: allowed,
      });
      expect(Boolean(detail.runningMateSurrogate)).toBe(vp);
    }
  );

  it("gives an owner a delegate-path briefing with coalition weakness in the primary phase", async () => {
    const userId = new ObjectId();
    const candidateId = new ObjectId();
    const campaignId = new ObjectId();
    const electionId = new ObjectId();
    const rowId = new ObjectId();
    const rivalId = new ObjectId();

    const campaign = ownerPresidentCampaign(candidateId, electionId, campaignId);
    registerCampaignCollections();
    db.collectionMocks["campaigns"]!.findOne.mockResolvedValue(campaign);
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: candidateId,
      name: "Nominee",
    });
    // Primary phase: primary still open (turn 5 < 8), not ended (5 < 12).
    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: electionId,
      countryId: "US",
      state: "US",
      electionType: "president",
      cycle: 2028,
      senateClass: null,
      status: "active",
      primaryEndTurn: 8,
      endTurn: 12,
    });
    // The owner's electionCandidate row — id used as the tally/ledger/delegate key.
    db.collectionMocks["electionCandidates"]!.find.mockReturnValue({
      toArray: async () => [
        { _id: rowId, status: "withdrawn", electionId, characterId: candidateId },
      ],
    } as never);
    db.collectionMocks["electionVoteTallies"]!.findOne.mockResolvedValue({
      _id: electionId,
      electionId,
      candidateNames: { [rowId.toString()]: "Nominee", [rivalId.toString()]: "Rival" },
      primaryDelegates: { "1": { [rowId.toString()]: 120, [rivalId.toString()]: 80 } },
      factorLedger: {
        recordedTurn: 5,
        byCandidateNational: [
          {
            candidateId: rowId.toString(),
            nominalWeight: 1,
            finalVotes: 1_000,
            factors: [],
            bucketAppeal: [
              {
                candidateId: rowId.toString(),
                bucket: "race:white",
                appealShare: 0.5,
                demoEP: 0.1,
                demoSP: 0.2,
              },
              {
                candidateId: rowId.toString(),
                bucket: "race:black",
                appealShare: 0.1,
                demoEP: -0.3,
                demoSP: -0.2,
              },
            ],
          },
          {
            // The rival takes most of the white vote and barely touches the
            // black vote, so the owner is losing the group that is the LARGER
            // part of their own coalition. Ranking on the owner's own appeal
            // share would lead with the group they actually hold.
            candidateId: rivalId.toString(),
            nominalWeight: 1,
            finalVotes: 1_000,
            factors: [],
            bucketAppeal: [
              {
                candidateId: rivalId.toString(),
                bucket: "race:white",
                appealShare: 0.9,
                demoEP: 0.1,
                demoSP: 0.2,
              },
              {
                candidateId: rivalId.toString(),
                bucket: "race:black",
                appealShare: 0.02,
                demoEP: -0.3,
                demoSP: -0.2,
              },
            ],
          },
        ],
      },
      turnSnapshots: [
        {
          turn: 5,
          participation: {
            calibrationId: "US-v1",
            baseline: 60,
            salience: 1,
            competitiveness: 2,
            access: -1,
            contact: 3,
            saturation: -0.5,
            resolvedTurnout: 64.5,
            economicSalience: 1,
            socialSalience: 1,
            competitivenessScore: 0.8,
          },
        },
      ],
      totalVotesByUnit: {},
    });

    const detail = await getCampaignDetail(
      db as never,
      campaignId,
      nomineeUser(candidateId, userId)
    );

    expect(detail.accessLevel).toBe("owner");
    expect(detail.briefing).toBeDefined();
    expect(detail.briefing?.path?.kind).toBe("delegate");
    if (detail.briefing?.path?.kind === "delegate") {
      expect(detail.briefing.path.won).toBe(120);
      expect(detail.briefing.path.needed).toBeGreaterThan(0);
      expect(detail.briefing.path.leaders[0]).toMatchObject({ delegates: 120, name: "Nominee" });
    }
    // Weakest means the group the owner is LOSING, not the one that happens to
    // be a small slice of their own coalition: they hold 5/14 of the white vote
    // and 5/6 of the black vote, so white leads.
    expect(detail.briefing?.coalitionWeakness[0]?.bucket).toBe("race:white");
    expect(detail.briefing!.coalitionWeakness[0]!.bucketShare).toBeLessThan(
      detail.briefing!.coalitionWeakness[1]!.bucketShare
    );
    expect(detail.briefing?.cashRunway.funds).toBe(500_000);
    expect(detail.briefing?.participationPlan).toMatchObject({
      expectedTurnout: 64.5,
      contactLift: 3,
    });
  });

  it("gives an owner a tipping-point EV briefing in the general phase", async () => {
    const userId = new ObjectId();
    const candidateId = new ObjectId();
    const campaignId = new ObjectId();
    const electionId = new ObjectId();
    const rowId = new ObjectId();
    const rivalId = new ObjectId();

    const campaign = ownerPresidentCampaign(candidateId, electionId, campaignId);
    registerCampaignCollections();
    db.collectionMocks["campaigns"]!.findOne.mockResolvedValue(campaign);
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: candidateId,
      name: "Nominee",
    });
    // General phase: primary closed (5 >= 3), not ended (5 < 10).
    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: electionId,
      countryId: "US",
      state: "US",
      electionType: "president",
      cycle: 2028,
      senateClass: null,
      status: "active",
      primaryEndTurn: 3,
      endTurn: 10,
    });
    db.collectionMocks["electionCandidates"]!.find.mockReturnValue({
      toArray: async () => [
        { _id: rowId, status: "withdrawn", electionId, characterId: candidateId },
      ],
    } as never);
    // states.find backs both loadApportionment and the tipping name map.
    db.collectionMocks["states"]!.find.mockReturnValue({
      toArray: async () => [
        { _id: "CA", name: "California" },
        { _id: "TX", name: "Texas" },
      ],
    } as never);
    db.collectionMocks["electionVoteTallies"]!.findOne.mockResolvedValue({
      _id: electionId,
      electionId,
      candidateNames: { [rowId.toString()]: "Nominee", [rivalId.toString()]: "Rival" },
      totalVotesByUnit: {
        CA: { [rowId.toString()]: 100, [rivalId.toString()]: 90 },
        TX: { [rowId.toString()]: 40, [rivalId.toString()]: 100 },
      },
    });

    const detail = await getCampaignDetail(
      db as never,
      campaignId,
      nomineeUser(candidateId, userId)
    );

    expect(detail.accessLevel).toBe("owner");
    expect(detail.briefing?.path?.kind).toBe("tipping");
    if (detail.briefing?.path?.kind === "tipping") {
      expect(detail.briefing.path.evNeeded).toBe(270);
      expect(detail.briefing.path.evHave).toBeGreaterThan(0);
      // CA is the closest state (5.3pt) and sorts ahead of TX (42.9pt).
      expect(detail.briefing.path.tippingStates[0]).toMatchObject({
        stateId: "CA",
        name: "California",
      });
    }
  });

  it("withholds the briefing from a non-owner viewer (fog of war)", async () => {
    const userId = new ObjectId();
    const candidateId = new ObjectId();
    const viewerCharacterId = new ObjectId();
    const campaignId = new ObjectId();
    const electionId = new ObjectId();

    const campaign = ownerPresidentCampaign(candidateId, electionId, campaignId);
    registerCampaignCollections();
    db.collectionMocks["campaigns"]!.findOne.mockResolvedValue(campaign);
    // Candidate name lookup returns the candidate; ownership lookup returns null
    // so the viewer is neither nominee nor manager.
    db.collectionMocks["characters"]!.findOne.mockImplementation(async (query) => {
      const record = query as Record<string, unknown>;
      if (record._id instanceof ObjectId && record._id.equals(candidateId) && !record.userId) {
        return { _id: candidateId, name: "Nominee" };
      }
      return null;
    });
    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: electionId,
      countryId: "US",
      state: "US",
      electionType: "president",
      cycle: 2028,
      senateClass: null,
      status: "active",
      primaryEndTurn: 8,
      endTurn: 12,
    });

    const viewer: AuthUserWithCharacter = {
      userId: userId.toString(),
      username: "rival",
      email: "rival@example.com",
      role: "user",
      hasCharacter: true,
      character: {
        _id: viewerCharacterId,
        userId,
        name: "Rival Op",
        countryId: "US",
        party: "2",
      } as Character,
    };

    const detail = await getCampaignDetail(db as never, campaignId, viewer);

    expect(detail.accessLevel).not.toBe("owner");
    expect(detail.briefing).toBeUndefined();
    expect(detail.budget).toBeUndefined();
    expect(detail.mediaSpendingReceipt).toBeUndefined();
  });
});

it("campaign-manager quotes scale generated amounts while retaining treasury face value", async () => {
  const { db, campaignId, user } = await setUpOwnedCampaign();
  const before = await getCampaignDetail(db as never, campaignId, user);
  db.collection("gameConfig").findOne.mockResolvedValue({ campaignEraPriceLevelEnabled: true });
  db.collection("gameState").findOne.mockResolvedValue({ preset: "1991-default" });
  const after = await getCampaignDetail(db as never, campaignId, user);
  expect(after.priceLevel).toBe(0.35808);
  expect(after.funds).toBe(before.funds);
  expect(after.nextUpgradeCosts?.fundraising?.funds).toBe(
    Math.round((before.nextUpgradeCosts?.fundraising?.funds ?? 0) * 0.35808)
  );
});

describe("campaign budget office upkeep", () => {
  it.each([
    { status: "active", suspended: false, count: 0, raceStatus: "active", charged: 0 },
    { status: "active", suspended: false, count: 2, raceStatus: "active", charged: 2 },
    { status: "active", suspended: true, count: 2, raceStatus: "active", charged: 2 },
    { status: "archived", suspended: false, count: 2, raceStatus: "active", charged: 0 },
    { status: "active", suspended: false, count: 2, raceStatus: "completed", charged: 0 },
  ])(
    "previews $charged offices for $status suspended=$suspended race=$raceStatus",
    async ({ status, suspended, count, raceStatus, charged }) => {
      const { db, campaignId, user } = await setUpOwnedCampaign();
      const campaign = await db.collection("campaigns").findOne({});
      Object.assign(campaign, {
        status,
        fieldOfficeCount: 99,
        fundraisingTree: { starter: true, a: 2, b: 1, c: 0 },
        groundGameTree: { starter: true, a: 1, b: 2, c: 1 },
      });
      const election = await db.collection("elections").findOne({});
      election.status = raceStatus;
      db.collection("electionCandidates").find.mockReturnValue({
        toArray: async () => [
          {
            _id: new ObjectId(),
            characterId: campaign.candidateId,
            status: "active",
            campaignSuspended: suspended,
          },
        ],
      });
      db.collection("campaignFieldOffices").find.mockReturnValue({
        toArray: async () =>
          Array.from({ length: count }, () => ({ campaignId, electionId: campaign.electionId })),
      });
      db.collection("gameConfig").findOne.mockResolvedValue({ campaignEraPriceLevelEnabled: true });
      db.collection("gameState").findOne.mockResolvedValue({ preset: "1991-default" });
      const { calculateCampaignIncome } = await import("@/lib/campaigns/income");
      const { calculateMaintenanceCosts } = await import("@/lib/campaigns/maintenance");
      const { getTreeMaintenanceCost } = await import("@/lib/campaigns/upgradeCosts");
      const detail = await getCampaignDetail(db as never, campaignId, user);
      const regular = status !== "archived" && !suspended;
      const local = (n: number) => Math.round(n * 0.35808);
      const income = regular ? local(calculateCampaignIncome(campaign)) : 0;
      const ops = regular ? local(calculateMaintenanceCosts(campaign)) : 0;
      const officeCost = charged * local(6_000);
      expect(detail.budget!.expenses.fieldOfficeMaintenance).toBe(officeCost);
      expect(detail.budget!.expenses.fundraisingMaintenance).toBe(
        regular ? local(getTreeMaintenanceCost("fundraising", campaign.fundraisingTree)) : 0
      );
      expect(detail.budget!.expenses.total).toBe(ops + officeCost);
      expect(detail.budget!.netIncome).toBe(income - ops - officeCost);
      if (status !== "archived")
        expect(detail.briefing!.cashRunway.netPerTurn).toBe(income - ops - officeCost);
    }
  );
});

it("uses the preset currency for detail income and excludes unsupported geographic offices", async () => {
  const { db, campaignId, user } = await setUpOwnedCampaign();
  user.isAdmin = true;
  const election = await db.collection("elections").findOne({});
  election.countryId = "FR";
  db.collection("gameConfig").findOne.mockResolvedValue({ campaignEraPriceLevelEnabled: true });
  db.collection("gameState").findOne.mockResolvedValue({ preset: "2027-default" });
  db.collection("exchangeRates").find.mockReturnValue({
    toArray: async () => [
      { currencyCode: "EUR", baseRate: 0.82 },
      { currencyCode: "FRF", baseRate: 6.75 },
    ],
  });
  db.collection("campaignFieldOffices").find.mockReturnValue({
    toArray: async () => [{ campaignId, electionId: election._id }],
  });
  const detail = await getCampaignDetail(db as never, campaignId, user);
  expect(detail.currencyCode).toBe("EUR");
  expect(detail.budget!.income.total).toBe(Math.round(60_000 * ERA_PRICE_LEVEL["2027"] * 0.82));
  expect(detail.budget!.expenses.fieldOfficeMaintenance).toBe(0);
  expect(detail.funds).toBe(125_000);
});
