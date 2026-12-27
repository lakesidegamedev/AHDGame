import { describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/news", () => ({
  createSystemNewsPost: vi.fn().mockResolvedValue(undefined),
}));

import { endorseElectionCandidate } from "./endorseCandidate";

describe("endorseElectionCandidate", () => {
  function seedWorld(candidateEconomic: number) {
    const memory = createInMemoryDb();
    const leaderId = new ObjectId();
    const unionId = new ObjectId();
    const electionId = new ObjectId();
    const candidateId = new ObjectId();
    const candCharId = new ObjectId();

    memory.seed("gameState", [{ _id: "current", currentTurn: 50, isProcessingTurn: false }]);
    memory.seed("unions", [
      {
        _id: unionId,
        countryId: "US",
        sectorType: "manufacturing",
        name: "United Steelworkers",
        ownerId: leaderId,
        ownerType: "character",
        treasury: 5000,
        strength: 120,
        approval: 70,
        lastCalledStrikeTurn: null,
        demandedWageLevel: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        countryId: "US",
        representingUnionId: unionId,
        workers: 10_000,
        unionization: 65,
      },
    ]);
    memory.seed("elections", [
      {
        _id: electionId,
        countryId: "US",
        electionType: "senate",
        state: "PA",
        status: "active",
      },
    ]);
    memory.seed("electionCandidates", [
      {
        _id: candidateId,
        electionId,
        characterId: candCharId,
        characterName: "Jane Doe",
        party: "1",
        status: "active",
      },
    ]);
    memory.seed("characters", [
      {
        _id: candCharId,
        name: "Jane Doe",
        policies: { economic: candidateEconomic, social: 0 },
      },
    ]);

    return {
      memory,
      db: memory as never,
      leader: { _id: leaderId, name: "Union Boss", countryId: "US" } as never,
      unionId: unionId.toHexString(),
      electionId: electionId.toHexString(),
      candidateId: candidateId.toHexString(),
    };
  }

  it("endorses an aligned candidate, persists record, and enforces one-per-race guard", async () => {
    const { memory, db, leader, unionId, electionId, candidateId } = seedWorld(-6);

    const first = await endorseElectionCandidate(db, leader, unionId, {
      electionId,
      candidateId,
    });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.endorsement.isBackfire).toBe(false);
      expect(first.endorsement.effectDelta).toBeGreaterThan(0);
    }

    const stored = await memory
      .collection("unionEndorsements")
      .find({ kind: "candidate" })
      .toArray();
    expect(stored).toHaveLength(1);

    // One-per-race guard blocks duplicate endorsement
    const second = await endorseElectionCandidate(db, leader, unionId, {
      electionId,
      candidateId,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.status).toBe(409);
    }
  });

  it("triggers ideological backfire penalty and union approval hit for anti-labour candidates", async () => {
    const { memory, db, leader, unionId, electionId, candidateId } = seedWorld(8);

    const res = await endorseElectionCandidate(db, leader, unionId, {
      electionId,
      candidateId,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.endorsement.isBackfire).toBe(true);
      expect(res.endorsement.effectDelta).toBeLessThan(0);
      expect(res.endorsement.unionApprovalPenalty).toBeGreaterThan(0);
    }

    const updatedUnion = (await memory
      .collection("unions")
      .findOne({ _id: new ObjectId(unionId) })) as { approval?: number } | null;
    expect(updatedUnion?.approval).toBeLessThan(70);
  });
});
