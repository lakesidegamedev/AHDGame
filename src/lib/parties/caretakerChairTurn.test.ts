import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { processCaretakerPartyChairs } from "./caretakerChairTurn";

vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));

const now = new Date("2027-01-05T12:00:00Z");

function partyDoc(overrides: Record<string, unknown>) {
  return {
    _id: new ObjectId(),
    countryId: "US",
    sequentialId: 7,
    name: "Civic Reform",
    abbreviation: "CR",
    color: "#112233",
    economicPosition: 2,
    socialPosition: 1,
    committeeIds: [],
    chairId: null,
    viceChairId: null,
    treasurerId: null,
    isDefault: false,
    isDefunct: false,
    coalitionId: null,
    memberCount: 10,
    ...overrides,
  };
}

function nppDoc(partySeq: number, overrides: Record<string, unknown> = {}) {
  return {
    _id: new ObjectId(),
    countryId: "US",
    party: String(partySeq),
    name: "Synthetic NPP",
    policies: { economic: 2, social: 1 },
    currentOffice: "house",
    politicalInfluence: 50,
    retiredAt: null,
    ...overrides,
  };
}

describe("processCaretakerPartyChairs seating", () => {
  it("seats a sitting NPP for a chairless party and clears stale seats", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const staleNppId = new ObjectId();
    const a = partyDoc({ sequentialId: 7 });
    const b = partyDoc({
      sequentialId: 8,
      name: "Chaired Party",
      chairId: new ObjectId(),
      caretakerChair: { nppId: staleNppId, sinceTurn: 10 },
    });
    const c = partyDoc({ sequentialId: 9, name: "No Members" });
    const d = partyDoc({
      sequentialId: 10,
      name: "Former Members",
      caretakerChair: { nppId: new ObjectId(), sinceTurn: 10 },
    });
    const npp = nppDoc(7);
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 200,
        isProcessing: false,
        worldEpochId: "synthetic",
        nppAutonomyLevel: "v2",
      },
    ]);
    memory.seed("politicalParties", [a, b, c, d]);
    memory.seed("npps", [npp]);

    const result = await processCaretakerPartyChairs(db, 200, now);

    expect(result.seated).toBe(1);
    expect(result.cleared).toBe(2);
    const parties = await db.collection("politicalParties").find({}).toArray();
    const byId = new Map(parties.map((p) => [(p._id as ObjectId).toString(), p]));
    expect(byId.get(a._id.toString())?.caretakerChair).toMatchObject({
      nppId: npp._id,
      sinceTurn: 200,
    });
    expect(byId.get(b._id.toString())?.caretakerChair).toBeUndefined();
    expect(byId.get(c._id.toString())?.caretakerChair).toBeUndefined();
    expect(byId.get(d._id.toString())?.caretakerChair).toBeUndefined();
  });

  it("does nothing when the feature is switched off", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const a = partyDoc({ sequentialId: 7 });
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 200,
        isProcessing: false,
        worldEpochId: "synthetic",
        nppAutonomyLevel: "v2",
        nppCaretakerPartyChairsEnabled: false,
      },
    ]);
    memory.seed("politicalParties", [a]);
    memory.seed("npps", [nppDoc(7)]);

    const result = await processCaretakerPartyChairs(db, 200, now);

    expect(result.seated).toBe(0);
    expect(await db.collection("politicalParties").findOne({ _id: a._id })).not.toHaveProperty(
      "caretakerChair"
    );
  });
});

describe("processCaretakerPartyChairs Phase 1 and Phase 2", () => {
  it("votes on a proposal, accepts an aligned invite, declines a hostile one, votes on coalition business", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const caretakerId = new ObjectId();
    const p1 = partyDoc({
      sequentialId: 7,
      caretakerChair: { nppId: caretakerId, sinceTurn: 180 },
    });
    const hostHuman = new ObjectId();
    const p2 = partyDoc({
      sequentialId: 8,
      name: "Unity Bloc",
      abbreviation: "UB",
      economicPosition: 1,
      socialPosition: 1,
      chairId: hostHuman,
    });
    const hostileHuman = new ObjectId();
    const p3 = partyDoc({
      sequentialId: 9,
      name: "Hard Line",
      abbreviation: "HL",
      economicPosition: 5,
      socialPosition: -5,
      chairId: hostileHuman,
    });
    const npp = nppDoc(7, { _id: caretakerId });
    const c1Id = new ObjectId();
    const c2Id = new ObjectId();
    const coalition1 = {
      _id: c1Id,
      sequentialId: 1,
      countryId: "US",
      name: "Unity Coalition",
      abbreviation: "UC",
      color: "#445566",
      chairPartyId: p2._id,
      chairCharacterId: hostHuman,
      members: [{ partyId: p2._id, partySequentialId: 8, joinedAt: now }],
      pendingInvites: [{ partyId: p1._id, invitedBy: hostHuman, invitedAt: now }],
      joinRequests: [],
      disbandVote: {
        startedBy: hostHuman,
        startedAt: now,
        closesAtTurn: 205,
        votes: [{ partyId: p2._id, characterId: hostHuman, vote: "no", votedAt: now }],
      },
      priorities: [
        {
          id: new ObjectId().toHexString(),
          type: "policy_theme",
          visibility: "public",
          status: "proposed",
          stance: "support",
          title: "Cut taxes",
          description: "Lower taxes.",
          policyThemeKey: "tax_relief",
          votes: [],
          createdBy: hostHuman,
          createdAt: now,
          updatedAt: now,
        },
      ],
      createdBy: hostHuman,
      createdAt: now,
      updatedAt: now,
    };
    const coalition2 = {
      _id: c2Id,
      sequentialId: 2,
      countryId: "US",
      name: "Hard Line Coalition",
      abbreviation: "HLC",
      color: "#778899",
      chairPartyId: p3._id,
      chairCharacterId: hostileHuman,
      members: [{ partyId: p3._id, partySequentialId: 9, joinedAt: now }],
      pendingInvites: [{ partyId: p1._id, invitedBy: hostileHuman, invitedAt: now }],
      joinRequests: [],
      disbandVote: null,
      priorities: [],
      createdBy: hostileHuman,
      createdAt: now,
      updatedAt: now,
    };
    const proposalId = new ObjectId();
    const proposal = {
      _id: proposalId,
      type: "rename",
      status: "open",
      partyId: p1._id,
      countryId: "US",
      proposedBy: new ObjectId(),
      createdAtTurn: 150,
      expiresAtTurn: 220,
      createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
      updatedAt: now,
      rename: { newName: "Renewed Reform", newAbbreviation: "RR" },
      proposingVotes: [],
    };
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 200,
        isProcessing: false,
        worldEpochId: "synthetic",
        nppAutonomyLevel: "v2",
      },
    ]);
    memory.seed("politicalParties", [p1, p2, p3]);
    memory.seed("npps", [npp]);
    memory.seed("coalitions", [coalition1, coalition2]);
    memory.seed("committeeProposals", [proposal]);

    const result = await processCaretakerPartyChairs(db, 200, now);

    // Proposal vote: caretaker is the only eligible voter and approves the rename.
    expect(result.proposalVotesCast).toBe(1);
    const storedProposal = await db.collection("committeeProposals").findOne({ _id: proposalId });
    expect(storedProposal?.status).toBe("passed");
    expect(storedProposal?.proposingVotes).toEqual([
      expect.objectContaining({ voterId: caretakerId, vote: "yes" }),
    ]);
    expect((await db.collection("politicalParties").findOne({ _id: p1._id }))?.name).toBe(
      "Renewed Reform"
    );

    // Invitations: accepted the aligned coalition, declined the hostile one.
    expect(result.inviteResponses).toBe(2);
    const storedC1 = await db.collection("coalitions").findOne({ _id: c1Id });
    expect(storedC1?.pendingInvites).toEqual([]);
    expect(storedC1?.members?.some((m: { partyId: ObjectId }) => m.partyId.equals(p1._id))).toBe(
      true
    );
    const storedC2 = await db.collection("coalitions").findOne({ _id: c2Id });
    expect(storedC2?.pendingInvites).toEqual([]);
    expect(storedC2?.members?.some((m: { partyId: ObjectId }) => m.partyId.equals(p1._id))).toBe(
      false
    );

    // Joined coalition: priority vote recorded and disband vote answered no.
    const priority = storedC1?.priorities?.[0];
    expect(priority?.votes).toEqual([
      expect.objectContaining({ partyId: p1._id, chairCharacterId: caretakerId, vote: "support" }),
    ]);
    expect(
      storedC1?.disbandVote?.votes?.some(
        (v: { partyId: ObjectId; vote: string }) => v.partyId.equals(p1._id) && v.vote === "no"
      )
    ).toBe(true);
    expect(result.priorityVotesCast).toBe(1);
    expect(result.disbandVotesCast).toBe(1);
    expect(result.coalitionsCreated).toBe(0);
  });

  it("starts a coalition with the closest aligned chair-led party right after an election", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const caretakerId = new ObjectId();
    const p1 = partyDoc({
      sequentialId: 7,
      economicPosition: 1,
      socialPosition: 1,
      caretakerChair: { nppId: caretakerId, sinceTurn: 380 },
    });
    const alignedHuman = new ObjectId();
    const p2 = partyDoc({
      sequentialId: 8,
      name: "Unity Bloc",
      abbreviation: "UB",
      economicPosition: 2,
      socialPosition: 1,
      chairId: alignedHuman,
    });
    const hostileHuman = new ObjectId();
    const p3 = partyDoc({
      sequentialId: 9,
      name: "Hard Line",
      abbreviation: "HL",
      economicPosition: -5,
      socialPosition: -5,
      chairId: hostileHuman,
      coalitionId: new ObjectId(),
    });
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 400,
        isProcessing: false,
        worldEpochId: "synthetic",
        nppAutonomyLevel: "v2",
      },
    ]);
    memory.seed("politicalParties", [p1, p2, p3]);
    memory.seed("npps", [nppDoc(7, { _id: caretakerId })]);
    memory.seed("elections", [
      { _id: new ObjectId(), countryId: "US", status: "resolved", endTurn: 395 },
    ]);

    const result = await processCaretakerPartyChairs(db, 400, now);

    expect(result.coalitionsCreated).toBe(1);
    const created = await db.collection("coalitions").findOne({ chairPartyId: p1._id });
    expect(created).not.toBeNull();
    expect(created?.name).toBe("Civic Reform Alliance");
    expect(created?.chairCharacterId).toBeNull();
    expect(created?.members?.map((m: { partyId: ObjectId }) => m.partyId.toString())).toEqual([
      p1._id.toString(),
    ]);
    expect(
      created?.pendingInvites?.map((i: { partyId: ObjectId }) => i.partyId.toString())
    ).toEqual([p2._id.toString()]);
    expect(created?.priorities).toHaveLength(1);
    expect(created?.priorities?.[0]).toMatchObject({
      policyThemeKey: "economic_growth",
      status: "active",
      stance: "support",
    });
    expect(
      created?.priorities?.[0]?.votes?.some(
        (v: { partyId: ObjectId; chairCharacterId: ObjectId }) =>
          v.partyId.equals(p1._id) && v.chairCharacterId.equals(caretakerId)
      )
    ).toBe(true);
    const updatedP1 = await db.collection("politicalParties").findOne({ _id: p1._id });
    expect(updatedP1?.coalitionId).toEqual(created?._id);
    expect(updatedP1?.caretakerChair?.lastCoalitionChangeTurn).toBe(400);
  });

  it("does not start a coalition outside the post-election window", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const caretakerId = new ObjectId();
    const p1 = partyDoc({
      sequentialId: 7,
      caretakerChair: { nppId: caretakerId, sinceTurn: 100 },
    });
    const p2 = partyDoc({
      sequentialId: 8,
      economicPosition: 2,
      socialPosition: 1,
      chairId: new ObjectId(),
    });
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 400,
        isProcessing: false,
        worldEpochId: "synthetic",
        nppAutonomyLevel: "v2",
      },
    ]);
    memory.seed("politicalParties", [p1, p2]);
    memory.seed("npps", [nppDoc(7, { _id: caretakerId })]);
    memory.seed("elections", [
      { _id: new ObjectId(), countryId: "US", status: "resolved", endTurn: 300 },
    ]);

    const result = await processCaretakerPartyChairs(db, 400, now);

    expect(result.coalitionsCreated).toBe(0);
    expect(await db.collection("coalitions").countDocuments({})).toBe(0);
  });
});
