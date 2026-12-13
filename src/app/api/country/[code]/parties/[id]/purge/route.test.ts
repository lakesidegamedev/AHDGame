import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/db/partyLookup", () => ({ findPartyBySequentialId: vi.fn() }));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn() }));
vi.mock("@/lib/utils/electionCandidacy", () => ({
  withdrawFromMismatchedPrimaries: vi.fn(),
  cleanupPartyPositionsOnSwitch: vi.fn(),
}));
vi.mock("@/lib/caucus/cleanupCaucusParticipationForCharacters", () => ({
  cleanupCaucusParticipationForCharacters: vi.fn().mockResolvedValue({
    candidaciesWithdrawn: 0,
    votesDeleted: 0,
    membershipsClosed: 0,
    factionIdsCleared: 0,
    chairSeatsCleared: 0,
    viceChairSeatsCleared: 0,
  }),
}));
vi.mock("@/lib/turn/partyOrg/presence", () => ({ updatePartyPresence: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));

function makeRequest(characterId: ObjectId, reason?: string) {
  return new Request("http://localhost/api/country/us/parties/1/purge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      characterId: characterId.toString(),
      ...(reason !== undefined ? { reason } : {}),
    }),
  });
}

describe("POST /api/country/[code]/parties/[id]/purge", () => {
  let db: MockDb;
  const chairId = new ObjectId();
  const targetId = new ObjectId();
  const partyObjectId = new ObjectId();

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("characters");
    db.collection("electedOfficials");
    db.collection("politicalParties");
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      partyPurgeEnabled: true,
    });

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: {
        userId: new ObjectId().toString(),
        username: "chair",
        isAdmin: false,
        character: {
          _id: chairId,
          name: "Party Chair",
          countryId: "US",
        },
      },
    } as never);

    const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      _id: partyObjectId,
      sequentialId: 1,
      countryId: "US",
      name: "Test Party",
      chairId,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [targetId],
    } as never);

    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: targetId,
      userId: new ObjectId(),
      name: "Committee Member",
      party: "1",
      countryId: "US",
      homeState: "CA",
      partyInfluence: 20,
    });
  });

  it("rejects purges by default when gameState.partyPurgeEnabled is unset or false", async () => {
    db.collectionMocks["gameState"]!.findOne.mockResolvedValue({ _id: "current" });

    const { POST } = await import("./route");
    const response = await POST(makeRequest(targetId), {
      params: Promise.resolve({ code: "us", id: "1" }),
    });

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.error).toMatch(/disabled/i);
    expect(db.collectionMocks["characters"]!.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks["politicalParties"]!.updateOne).not.toHaveBeenCalled();

    db.collectionMocks["gameState"]!.findOne.mockResolvedValue({
      _id: "current",
      partyPurgeEnabled: false,
    });
    const explicitOff = await POST(makeRequest(targetId), {
      params: Promise.resolve({ code: "us", id: "1" }),
    });
    expect(explicitOff.status).toBe(403);
  });

  it("blocks purging a seated national committee member", async () => {
    const { POST } = await import("./route");
    const response = await POST(makeRequest(targetId), {
      params: Promise.resolve({ code: "us", id: "1" }),
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toMatch(/committee members cannot be expelled/i);
    expect(db.collectionMocks["characters"]!.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks["politicalParties"]!.updateOne).not.toHaveBeenCalled();

    const { getCurrentTurn } = await import("@/lib/turn/currentTurn");
    expect(getCurrentTurn).not.toHaveBeenCalled();
  });

  it("expels a regular member, records a permanent ban with reason, clears campaigner slot and founder marker", async () => {
    const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      _id: partyObjectId,
      sequentialId: 1,
      countryId: "US",
      name: "Test Party",
      chairId,
      viceChairId: null,
      treasurerId: null,
      campaignerIds: [targetId],
      committeeIds: [],
      expelledMembers: [],
    } as never);

    const { getCurrentTurn } = await import("@/lib/turn/currentTurn");
    vi.mocked(getCurrentTurn).mockResolvedValue(500);

    const { POST } = await import("./route");
    const response = await POST(makeRequest(targetId, "Sabotaging primary slates"), {
      params: Promise.resolve({ code: "us", id: "1" }),
    });
    expect(response.status).toBe(200);

    const charUpdate = db.collectionMocks["characters"]!.updateOne.mock.calls.find(
      (c) => (c[0] as { _id?: ObjectId })._id?.toString() === targetId.toString()
    )!;
    expect(charUpdate).toBeTruthy();
    // Expulsion must write before the Chair debit so a rejected re-check can never charge the Chair.
    const firstCharTarget = (
      db.collectionMocks["characters"]!.updateOne.mock.calls[0][0] as { _id?: ObjectId }
    )._id?.toString();
    expect(firstCharTarget).toBe(targetId.toString());
    const update = charUpdate[1] as { $unset?: Record<string, unknown> };
    expect(update.$unset).toMatchObject({
      partyJoinedAt: "",
      lastPartySwitchAt: "",
      partyJoinedTurn: "",
      foundedPartyId: "",
    });

    const partyUpdate = db.collectionMocks["politicalParties"]!.updateOne.mock.calls[0][1] as {
      $set: {
        lastPurgeAtTurn: number;
        expelledMembers: Array<{ characterId: ObjectId; method: string; reason?: string }>;
      };
      $pull: Record<string, unknown>;
    };
    expect(partyUpdate.$set.lastPurgeAtTurn).toBe(500);
    expect(partyUpdate.$set.expelledMembers).toHaveLength(1);
    expect(partyUpdate.$set.expelledMembers[0]).toMatchObject({
      characterId: targetId,
      method: "purge",
      reason: "Sabotaging primary slates",
    });
    expect(partyUpdate.$pull).toMatchObject({
      campaignerIds: targetId,
      pendingJoinRequests: { characterId: targetId },
    });
  });

  it("enforces the 48-turn purge cooldown", async () => {
    const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      _id: partyObjectId,
      sequentialId: 1,
      countryId: "US",
      name: "Test Party",
      chairId,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [],
      lastPurgeAtTurn: 490,
    } as never);

    const { getCurrentTurn } = await import("@/lib/turn/currentTurn");
    vi.mocked(getCurrentTurn).mockResolvedValue(500);

    const { POST } = await import("./route");
    const response = await POST(makeRequest(targetId), {
      params: Promise.resolve({ code: "us", id: "1" }),
    });
    expect(response.status).toBe(429);
    const body = await response.json();
    expect(body.turnsRemaining).toBe(38);
  });

  describe("DELETE /api/country/[code]/parties/[id]/purge (lift ban)", () => {
    const viceChairId = new ObjectId();
    const bannedId = new ObjectId();
    const bannedUserId = new ObjectId();

    function makeDeleteRequest(characterId: ObjectId) {
      return new Request("http://localhost/api/country/us/parties/1/purge", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: characterId.toString() }),
      });
    }

    beforeEach(async () => {
      const { getCurrentTurn } = await import("@/lib/turn/currentTurn");
      vi.mocked(getCurrentTurn).mockResolvedValue(600);

      const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
      vi.mocked(findPartyBySequentialId).mockResolvedValue({
        _id: partyObjectId,
        sequentialId: 1,
        countryId: "US",
        name: "Test Party",
        chairId,
        viceChairId,
        treasurerId: null,
        committeeIds: [],
        expelledMembers: [
          {
            characterId: bannedId,
            characterName: "Banned Member",
            expelledAtTurn: 500,
            expelledAt: new Date("2026-12-01"),
            method: "purge",
          },
        ],
      } as never);

      db.collectionMocks["politicalParties"]!.updateOne.mockResolvedValue({
        matchedCount: 1,
        modifiedCount: 1,
      });
      db.collectionMocks["characters"]!.findOne.mockResolvedValue({
        _id: bannedId,
        userId: bannedUserId,
        name: "Banned Member",
      });
    });

    it("allows the Chair to lift a permanent ban even while instant purge is disabled", async () => {
      db.collectionMocks["gameState"]!.findOne.mockResolvedValue({
        _id: "current",
        partyPurgeEnabled: false,
      });

      const { DELETE } = await import("./route");
      const res = await DELETE(makeDeleteRequest(bannedId), {
        params: Promise.resolve({ code: "us", id: "1" }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.message).toContain("Banned Member");

      const { createNotification } = await import("@/lib/notifications");
      expect(createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: bannedUserId,
          type: "party_unbanned",
        })
      );
    });

    it("allows the acting Vice-Chair to lift a ban when the Chair seat is vacant", async () => {
      const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
      vi.mocked(requireAuthWithCharacter).mockResolvedValue({
        ok: true,
        user: {
          userId: new ObjectId().toString(),
          username: "vc",
          isBanned: false,
          character: { _id: viceChairId, name: "Acting VC", countryId: "US" },
        },
      } as never);

      const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
      vi.mocked(findPartyBySequentialId).mockResolvedValue({
        _id: partyObjectId,
        sequentialId: 1,
        countryId: "US",
        name: "Test Party",
        chairId: null,
        viceChairId,
        treasurerId: null,
        committeeIds: [],
        expelledMembers: [
          {
            characterId: bannedId,
            characterName: "Banned Member",
            expelledAtTurn: 500,
            expelledAt: new Date("2026-12-01"),
            method: "committee",
          },
        ],
      } as never);

      const { DELETE } = await import("./route");
      const res = await DELETE(makeDeleteRequest(bannedId), {
        params: Promise.resolve({ code: "us", id: "1" }),
      });
      expect(res.status).toBe(200);
    });

    it("rejects non-chair callers with 403", async () => {
      const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
      vi.mocked(requireAuthWithCharacter).mockResolvedValue({
        ok: true,
        user: {
          userId: new ObjectId().toString(),
          username: "member",
          isBanned: false,
          character: { _id: new ObjectId(), name: "Regular Member", countryId: "US" },
        },
      } as never);

      const { DELETE } = await import("./route");
      const res = await DELETE(makeDeleteRequest(bannedId), {
        params: Promise.resolve({ code: "us", id: "1" }),
      });
      expect(res.status).toBe(403);
      expect(db.collectionMocks["politicalParties"]!.updateOne).not.toHaveBeenCalled();
    });

    it("returns 404 when the character is not currently banned", async () => {
      const { DELETE } = await import("./route");
      const res = await DELETE(makeDeleteRequest(new ObjectId()), {
        params: Promise.resolve({ code: "us", id: "1" }),
      });
      expect(res.status).toBe(404);
    });
  });
});
