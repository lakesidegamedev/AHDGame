vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";
import { attemptResolution, setProposalCooldown } from "./proposals";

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

describe("committee expulsion and unban proposal resolution", () => {
  const CREATED = new Date("2026-12-10T00:00:00.000Z");
  const AFTER_WINDOW = new Date("2026-12-11T01:00:00.000Z");

  let db: MockDb;
  const partyId = new ObjectId();
  const chairId = new ObjectId();
  const comm1 = new ObjectId();
  const comm2 = new ObjectId();
  const targetId = new ObjectId();
  const targetUserId = new ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("committeeProposals");
    db.collection("politicalParties");
    db.collection("characters");
    db.collection("electedOfficials");

    db.collectionMocks["committeeProposals"]!.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });
    db.collectionMocks["politicalParties"]!.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });
  });

  function makeParty(overrides: Record<string, unknown> = {}) {
    return {
      _id: partyId,
      sequentialId: 4,
      countryId: "US",
      name: "Unity Party",
      chairId,
      viceChairId: null,
      treasurerId: null,
      committeeIds: [comm1, comm2],
      campaignerIds: [],
      expelledMembers: [],
      ...overrides,
    };
  }

  it("expels an eligible regular member and marks the proposal passed after the 24h window", async () => {
    const proposal: CommitteeProposal = {
      _id: new ObjectId(),
      type: "expelMember",
      status: "open",
      partyId,
      countryId: "US",
      proposedBy: chairId,
      createdAtTurn: 100,
      expiresAtTurn: 124,
      createdAt: CREATED,
      updatedAt: CREATED,
      proposingVotes: [
        { voterId: chairId, vote: "yes", votedAt: CREATED },
        { voterId: comm1, vote: "yes", votedAt: CREATED },
      ],
      expelMember: { targetCharacterId: targetId, reason: "Consistent sabotage" },
    };

    db.collectionMocks["committeeProposals"]!.findOne.mockResolvedValue(proposal);
    db.collectionMocks["politicalParties"]!.findOne.mockResolvedValue(makeParty());
    db.collectionMocks["characters"]!.findOne.mockImplementation(
      async (filter: Record<string, unknown>) => {
        if ((filter._id as ObjectId).equals(targetId)) {
          return {
            _id: targetId,
            userId: targetUserId,
            name: "Bad Actor",
            party: "4",
            countryId: "US",
            homeState: "OH",
          };
        }
        return { _id: chairId, name: "Party Chair" };
      }
    );

    await attemptResolution(db as unknown as Db, proposal, 110, { now: AFTER_WINDOW });

    const statuses = db.collectionMocks["committeeProposals"]!.updateOne.mock.calls.map(
      (call) => (call[1] as { $set?: { status?: string } }).$set?.status
    ).filter(Boolean);
    expect(statuses).toEqual(["passed"]);

    const partyWrite = db.collectionMocks["politicalParties"]!.updateOne.mock.calls[0][1] as {
      $set: { expelledMembers: Array<{ characterId: ObjectId; method: string; reason?: string }> };
    };
    expect(partyWrite.$set.expelledMembers).toHaveLength(1);
    expect(partyWrite.$set.expelledMembers[0]).toMatchObject({
      characterId: targetId,
      method: "committee",
      reason: "Consistent sabotage",
    });
  });

  it("rejects the proposal cleanly if the target won a committee seat before resolution", async () => {
    const proposal: CommitteeProposal = {
      _id: new ObjectId(),
      type: "expelMember",
      status: "open",
      partyId,
      countryId: "US",
      proposedBy: chairId,
      createdAtTurn: 100,
      expiresAtTurn: 124,
      createdAt: CREATED,
      updatedAt: CREATED,
      proposingVotes: [
        { voterId: chairId, vote: "yes", votedAt: CREATED },
        { voterId: comm1, vote: "yes", votedAt: CREATED },
      ],
      expelMember: { targetCharacterId: targetId },
    };

    db.collectionMocks["committeeProposals"]!.findOne.mockResolvedValue(proposal);
    // Target is now seated on the committee.
    db.collectionMocks["politicalParties"]!.findOne.mockResolvedValue(
      makeParty({ committeeIds: [comm1, comm2, targetId] })
    );
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: targetId,
      userId: targetUserId,
      name: "Newly Elected",
      party: "4",
      countryId: "US",
      homeState: "OH",
    });

    await attemptResolution(db as unknown as Db, proposal, 110, { now: AFTER_WINDOW });

    const statuses = db.collectionMocks["committeeProposals"]!.updateOne.mock.calls.map(
      (call) => (call[1] as { $set?: { status?: string } }).$set?.status
    ).filter(Boolean);
    expect(statuses).toEqual(["rejected"]);
    expect(db.collectionMocks["characters"]!.updateOne).not.toHaveBeenCalled();
  });

  it("lifts the permanent ban when an unbanMember proposal passes", async () => {
    const proposal: CommitteeProposal = {
      _id: new ObjectId(),
      type: "unbanMember",
      status: "open",
      partyId,
      countryId: "US",
      proposedBy: comm1,
      createdAtTurn: 200,
      expiresAtTurn: 224,
      createdAt: CREATED,
      updatedAt: CREATED,
      proposingVotes: [
        { voterId: comm1, vote: "yes", votedAt: CREATED },
        { voterId: comm2, vote: "yes", votedAt: CREATED },
      ],
      unbanMember: { targetCharacterId: targetId },
    };

    db.collectionMocks["committeeProposals"]!.findOne.mockResolvedValue(proposal);
    db.collectionMocks["politicalParties"]!.findOne.mockResolvedValue(
      makeParty({
        expelledMembers: [
          {
            characterId: targetId,
            characterName: "Reformed Member",
            expelledAtTurn: 150,
            expelledAt: CREATED,
            method: "purge",
          },
        ],
      })
    );
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: targetId,
      userId: targetUserId,
      name: "Reformed Member",
    });

    await attemptResolution(db as unknown as Db, proposal, 210, { now: AFTER_WINDOW });

    const statuses = db.collectionMocks["committeeProposals"]!.updateOne.mock.calls.map(
      (call) => (call[1] as { $set?: { status?: string } }).$set?.status
    ).filter(Boolean);
    expect(statuses).toEqual(["passed"]);
    expect(db.collectionMocks["politicalParties"]!.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: partyId }),
      expect.objectContaining({
        $pull: { expelledMembers: { characterId: targetId } },
      })
    );
  });

  it("does not write a party-wide proposal cooldown for expelMember or unbanMember", async () => {
    await setProposalCooldown(
      db as unknown as Db,
      { _id: new ObjectId(), type: "expelMember", partyId } as CommitteeProposal,
      100
    );
    await setProposalCooldown(
      db as unknown as Db,
      { _id: new ObjectId(), type: "unbanMember", partyId } as CommitteeProposal,
      100
    );
    expect(db.collectionMocks["politicalParties"]!.updateOne).not.toHaveBeenCalled();
  });
});
