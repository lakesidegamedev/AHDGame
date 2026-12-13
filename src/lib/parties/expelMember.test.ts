import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { PoliticalParty } from "@/lib/db/types/party";
import { executePartyMemberExpulsion, revokePartyMemberBan } from "./expelMember";

vi.mock("@/lib/utils/electionCandidacy", () => ({
  withdrawFromMismatchedPrimaries: vi.fn().mockResolvedValue({ withdrawnCount: 0, elections: [] }),
  cleanupPartyPositionsOnSwitch: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/caucus/cleanupCaucusParticipationForCharacters", () => ({
  cleanupCaucusParticipationForCharacters: vi.fn().mockResolvedValue({ membershipsClosed: 0 }),
}));
vi.mock("@/lib/turn/partyOrg/presence", () => ({ updatePartyPresence: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/parties/membershipEvents", () => ({
  emitPartyMembershipEvent: vi.fn().mockResolvedValue({}),
  buildPartyEventSnapshots: vi.fn().mockReturnValue({}),
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));

describe("executePartyMemberExpulsion and revokePartyMemberBan", () => {
  let db: MockDb;
  const partyObjectId = new ObjectId();
  const chairId = new ObjectId();
  const targetId = new ObjectId();
  const targetUserId = new ObjectId();
  const now = new Date("2026-12-12T12:00:00.000Z");

  function makeParty(overrides: Partial<PoliticalParty> = {}): PoliticalParty {
    return {
      _id: partyObjectId,
      sequentialId: 3,
      countryId: "US",
      name: "Civic Coalition",
      abbreviation: "CC",
      color: "#112233",
      economicPosition: 0,
      socialPosition: 0,
      chairId,
      viceChairId: null,
      treasurerId: null,
      campaignerIds: [targetId],
      committeeIds: [],
      memberCount: 5,
      isDefault: false,
      createdBy: chairId,
      treasury: 1000,
      nationalTaxRate: 0,
      politicalStrength: 0,
      createdAt: now,
      updatedAt: now,
      expelledMembers: [],
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("characters");
    db.collection("electedOfficials");
    db.collection("politicalParties");
  });

  it("expels a regular member, clears campaigner/pending slots, records permanent ban, and notifies", async () => {
    const result = await executePartyMemberExpulsion({
      db: db as unknown as Db,
      party: makeParty(),
      target: {
        _id: targetId,
        userId: targetUserId,
        name: "Sam Saboteur",
        party: "3",
        countryId: "US",
        homeState: "IL",
        partyInfluence: 40,
        purgeRejoinBlocks: [],
      },
      method: "committee",
      actor: { _id: chairId, name: "Party Chair" },
      currentTurn: 550,
      now,
      reason: "  Consistent sabotage  ",
      proposalId: new ObjectId(),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.entry).toMatchObject({
        characterId: targetId,
        characterName: "Sam Saboteur",
        expelledAtTurn: 550,
        method: "committee",
        reason: "Consistent sabotage",
      });
    }

    const charUpdate = db.collectionMocks["characters"]!.updateOne.mock.calls[0][1] as {
      $set: Record<string, unknown>;
      $unset: Record<string, unknown>;
    };
    expect(charUpdate.$set.party).toBe("independent");
    expect(charUpdate.$unset).toMatchObject({
      partyJoinedAt: "",
      lastPartySwitchAt: "",
      partyJoinedTurn: "",
      foundedPartyId: "",
    });

    const partyUpdate = db.collectionMocks["politicalParties"]!.updateOne.mock.calls[0][1] as {
      $inc: Record<string, number>;
      $set: { expelledMembers: Array<{ characterId: ObjectId; reason?: string }> };
      $pull: Record<string, unknown>;
    };
    expect(partyUpdate.$inc.memberCount).toBe(-1);
    expect(partyUpdate.$set.expelledMembers).toHaveLength(1);
    expect(partyUpdate.$set.expelledMembers[0].characterId.equals(targetId)).toBe(true);
    expect(partyUpdate.$set.expelledMembers[0].reason).toBe("Consistent sabotage");
    expect(partyUpdate.$pull).toMatchObject({
      campaignerIds: targetId,
      pendingJoinRequests: { characterId: targetId },
    });

    const { createNotification } = await import("@/lib/notifications");
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: targetUserId,
        type: "party_kicked",
        message: expect.stringContaining("Reason: Consistent sabotage"),
      })
    );
  });

  it("refuses to expel a seated committee member", async () => {
    const result = await executePartyMemberExpulsion({
      db: db as unknown as Db,
      party: makeParty({ committeeIds: [targetId] }),
      target: {
        _id: targetId,
        userId: targetUserId,
        name: "Committee Member",
        party: "3",
        countryId: "US",
        homeState: "IL",
      },
      method: "committee",
      actor: { _id: chairId, name: "Party Chair" },
      currentTurn: 550,
      now,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("committee");
    expect(db.collectionMocks["characters"]!.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks["politicalParties"]!.updateOne).not.toHaveBeenCalled();
  });

  it("lifts a permanent ban, clears legacy purge blocks, and notifies the player", async () => {
    db.collectionMocks["politicalParties"]!.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: targetId,
      userId: targetUserId,
      name: "Sam Saboteur",
    });

    const res = await revokePartyMemberBan({
      db: db as unknown as Db,
      party: makeParty({
        expelledMembers: [
          {
            characterId: targetId,
            characterName: "Sam Saboteur",
            expelledAtTurn: 550,
            expelledAt: now,
            method: "purge",
          },
        ],
      }),
      targetCharacterId: targetId,
      method: "chair",
      actor: { _id: chairId, name: "Party Chair" },
      currentTurn: 560,
      now,
    });

    expect(res.removed).toBe(true);
    expect(db.collectionMocks["politicalParties"]!.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: partyObjectId }),
      expect.objectContaining({
        $pull: { expelledMembers: { characterId: targetId } },
      })
    );
    expect(db.collectionMocks["characters"]!.updateOne).toHaveBeenCalledWith(
      { _id: targetId },
      expect.objectContaining({
        $pull: { purgeRejoinBlocks: { partyId: "3", countryId: "US" } },
      })
    );

    const { createNotification } = await import("@/lib/notifications");
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: targetUserId,
        type: "party_unbanned",
      })
    );
  });

  it("returns removed: false when character is not banned", async () => {
    const res = await revokePartyMemberBan({
      db: db as unknown as Db,
      party: makeParty({ expelledMembers: [] }),
      targetCharacterId: targetId,
      method: "committee",
      currentTurn: 560,
      now,
    });

    expect(res.removed).toBe(false);
    expect(db.collectionMocks["politicalParties"]!.updateOne).not.toHaveBeenCalled();
  });
});
