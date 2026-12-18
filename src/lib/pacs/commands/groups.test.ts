import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/pacs/pricing", () => ({
  loadPacPriceContext: vi.fn(async () => ({
    rates: { USD: 1 },
    preset: "2019-default",
    priceLevel: 1,
  })),
  pacLocalPerAnchor: vi.fn(() => 1),
}));

vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: vi.fn(async () => ({
    currentTurn: 2,
    lastTurnProcessed: new Date(),
    isActive: true,
    pausedAt: null,
    effectiveNow: new Date(),
    startingYear: 2019,
  })),
}));

vi.mock("@/lib/db/runWithOptionalTransaction", () => ({
  runWithOptionalTransaction: vi.fn(
    async (_inTransaction: unknown, withoutTransaction: () => Promise<unknown>) =>
      withoutTransaction()
  ),
}));

import { castPoliticalGroupHeadVote, contributeToPoliticalGroup } from "./groups";

describe("PAC group commands", () => {
  it("records a member contribution, ledger entry, and changes head by rolling vote", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const voterId = new ObjectId();
    const candidateId = new ObjectId();
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:test-commands",
        name: "Command Group",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        headCharacterId: voterId,
        treasury: 0,
        actionBudget: 10,
        disbursementPct: 0,
        scrutiny: 0,
        restrictedUntilTurn: null,
        unallocatedReceipts: 0,
        raceSpend: {},
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("characters", [
      {
        _id: voterId,
        name: "Voter",
        countryId: "US",
        currencyBalances: { campaign: 500 },
        funds: 500,
        actions: 5,
      },
      {
        _id: candidateId,
        name: "Candidate",
        countryId: "US",
        currencyBalances: { campaign: 0 },
        funds: 0,
        actions: 5,
      },
    ]);
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: voterId,
        characterName: "Voter",
        joinedTurn: 1,
        joinedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: candidateId,
        characterName: "Candidate",
        joinedTurn: 1,
        joinedAt: now,
      },
    ]);

    const db = memory as unknown as Db;
    const voter = {
      _id: voterId,
      name: "Voter",
      countryId: "US" as const,
    };
    await contributeToPoliticalGroup(db, voter as never, groupId, {
      contributor: "character",
      amount: 300,
      idempotencyKey: "contribution-key-1",
    });

    const character = (await memory.collection("characters").findOne({ _id: voterId })) as {
      currencyBalances?: { campaign?: number };
    } | null;
    expect(character?.currencyBalances?.campaign).toBe(200);
    const group = (await memory.collection("politicalGroups").findOne({ _id: groupId })) as {
      treasury?: number;
      unallocatedReceipts?: number;
    } | null;
    expect(group?.treasury).toBe(300);
    expect(group?.unallocatedReceipts).toBe(300);
    const contribution = await memory
      .collection("politicalGroupContributions")
      .findOne({ groupId, contributorKind: "character", contributorId: voterId });
    expect(contribution?.totalContributed).toBe(300);
    const ledger = await memory.collection("politicalGroupLedger").find({ groupId }).toArray();
    expect(ledger).toHaveLength(1);
    expect(ledger[0].type).toBe("contribution");

    const vote = await castPoliticalGroupHeadVote(db, voter as never, groupId, {
      voter: "character",
      candidateCharacterId: candidateId.toString(),
    });
    expect(vote.headChanged).toBe(true);
    expect(vote.winnerCharacterId).toBe(candidateId.toString());
    const updatedGroup = (await memory.collection("politicalGroups").findOne({ _id: groupId })) as {
      headCharacterId?: ObjectId;
    } | null;
    expect(updatedGroup?.headCharacterId?.toString()).toBe(candidateId.toString());
  });

  it("writes unkeyed contributions without a null idempotencyKey", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const voterId = new ObjectId();
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:test-unkeyed",
        name: "Unkeyed Group",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        headCharacterId: voterId,
        treasury: 0,
        actionBudget: 10,
        disbursementPct: 0,
        scrutiny: 0,
        restrictedUntilTurn: null,
        unallocatedReceipts: 0,
        raceSpend: {},
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("characters", [
      {
        _id: voterId,
        name: "Voter",
        countryId: "US",
        currencyBalances: { campaign: 5000 },
        funds: 5000,
        actions: 5,
      },
    ]);
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: voterId,
        characterName: "Voter",
        joinedTurn: 1,
        joinedAt: now,
      },
    ]);

    const db = memory as unknown as Db;
    const voter = { _id: voterId, name: "Voter", countryId: "US" as const };
    await contributeToPoliticalGroup(db, voter as never, groupId, {
      contributor: "character",
      amount: 300,
    });
    await contributeToPoliticalGroup(db, voter as never, groupId, {
      contributor: "character",
      amount: 300,
    });

    const ledger = await memory
      .collection("politicalGroupLedger")
      .find({ groupId, type: "contribution" })
      .toArray();
    expect(ledger).toHaveLength(2);
    for (const entry of ledger) {
      // A stored null would collide on the sparse unique idempotencyKey index.
      expect(Object.prototype.hasOwnProperty.call(entry, "idempotencyKey")).toBe(false);
    }
  });

  it("rejects member head votes on sponsored PACs", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const memberId = new ObjectId();
    const chairId = new ObjectId();
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "party:us:9",
        name: "Sponsored PAC",
        countryId: "US",
        kind: "party",
        policyArea: "party",
        sponsorPartyId: "9",
        headCharacterId: chairId,
        treasury: 0,
        actionBudget: 10,
        disbursementPct: 0,
        scrutiny: 0,
        restrictedUntilTurn: null,
        unallocatedReceipts: 0,
        raceSpend: {},
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("characters", [{ _id: memberId, name: "Member", countryId: "US" }]);
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: memberId,
        characterName: "Member",
        joinedTurn: 1,
        joinedAt: now,
      },
    ]);
    const db = memory as unknown as Db;
    await expect(
      castPoliticalGroupHeadVote(
        db,
        { _id: memberId, name: "Member", countryId: "US" } as never,
        groupId,
        {
          voter: "character",
          candidateCharacterId: memberId.toString(),
        }
      )
    ).rejects.toThrow(/Sponsored PAC/);
  });
});
