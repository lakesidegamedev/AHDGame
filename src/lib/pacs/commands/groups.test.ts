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

import {
  castPoliticalGroupHeadVote,
  contributeToPoliticalGroup,
  createPoliticalGroup,
  leavePoliticalGroup,
} from "./groups";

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

  it("refuses group founding when the player already belongs to a group without debiting", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const existingGroupId = new ObjectId();
    const characterId = new ObjectId();
    memory.seed("characters", [
      {
        _id: characterId,
        name: "Founder",
        countryId: "US",
        currencyBalances: { campaign: 5000 },
        funds: 5000,
        actions: 10,
      },
    ]);
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId: existingGroupId,
        countryId: "US",
        characterId,
        characterName: "Founder",
        joinedTurn: 1,
        joinedAt: now,
      },
    ]);

    const db = memory as unknown as Db;
    await expect(
      createPoliticalGroup(db, { _id: characterId, name: "Founder", countryId: "US" } as never, {
        name: "Second Group",
        policyArea: "energy",
      })
    ).rejects.toThrow(/already belong/i);

    const charAfter = (await memory.collection("characters").findOne({ _id: characterId })) as {
      actions?: number;
      currencyBalances?: { campaign?: number };
    } | null;
    expect(charAfter?.actions).toBe(10);
    expect(charAfter?.currencyBalances?.campaign).toBe(5000);
    expect(await memory.collection("politicalGroups").countDocuments({})).toBe(0);
  });

  it("rejects zero-contribution member head votes instead of silently accepting", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const memberId = new ObjectId();
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:zero-weight",
        name: "Zero Weight PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        headCharacterId: null,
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
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: memberId,
        characterName: "Unfunded Member",
        joinedTurn: 1,
        joinedAt: now,
      },
    ]);

    const db = memory as unknown as Db;
    await expect(
      castPoliticalGroupHeadVote(
        db,
        { _id: memberId, name: "Unfunded Member", countryId: "US" } as never,
        groupId,
        { voter: "character", candidateCharacterId: memberId.toString() }
      )
    ).rejects.toThrow(/Contribute campaign funds/i);
  });

  it("re-tallies head leadership when a contribution pushes an endorsed candidate past 50%", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const aliceId = new ObjectId();
    const bobId = new ObjectId();
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:retally",
        name: "Retally PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        headCharacterId: bobId,
        treasury: 1200,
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
        _id: aliceId,
        name: "Alice",
        countryId: "US",
        currencyBalances: { campaign: 5000 },
        funds: 5000,
      },
      { _id: bobId, name: "Bob", countryId: "US", currencyBalances: { campaign: 0 }, funds: 0 },
    ]);
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: aliceId,
        characterName: "Alice",
        joinedTurn: 1,
        joinedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: bobId,
        characterName: "Bob",
        joinedTurn: 1,
        joinedAt: now,
      },
    ]);
    memory.seed("politicalGroupContributions", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        contributorKind: "character",
        contributorId: aliceId,
        contributorName: "Alice",
        totalContributed: 400,
        lastContributionTurn: 1,
        lastContributionAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        contributorKind: "character",
        contributorId: bobId,
        contributorName: "Bob",
        totalContributed: 800,
        lastContributionTurn: 1,
        lastContributionAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("politicalGroupHeadVotes", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        voterKind: "character",
        voterId: aliceId,
        candidateCharacterId: aliceId,
        updatedTurn: 1,
        updatedAt: now,
      },
    ]);

    const db = memory as unknown as Db;
    const result = await contributeToPoliticalGroup(
      db,
      { _id: aliceId, name: "Alice", countryId: "US" } as never,
      groupId,
      { contributor: "character", amount: 1000 }
    );
    expect(result.group.headCharacterId?.toString()).toBe(aliceId.toString());
  });

  it("preserves sponsored PAC head on leave and re-tallies non-sponsored PAC head on leave", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const partyGroupId = new ObjectId();
    const chairId = new ObjectId();
    const playerGroupId = new ObjectId();
    const departingHeadId = new ObjectId();
    const remainingMemberId = new ObjectId();

    memory.seed("politicalGroups", [
      {
        _id: partyGroupId,
        sourceKey: "party:us:1",
        name: "Party PAC",
        countryId: "US",
        kind: "party",
        policyArea: "party",
        sponsorPartyId: "1",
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
      {
        _id: playerGroupId,
        sourceKey: "player:leave-retally",
        name: "Player PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        headCharacterId: departingHeadId,
        treasury: 1500,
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
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId: partyGroupId,
        countryId: "US",
        characterId: chairId,
        characterName: "Chair",
        joinedTurn: 1,
        joinedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId: playerGroupId,
        countryId: "US",
        characterId: departingHeadId,
        characterName: "Departing",
        joinedTurn: 1,
        joinedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId: playerGroupId,
        countryId: "US",
        characterId: remainingMemberId,
        characterName: "Remaining",
        joinedTurn: 1,
        joinedAt: now,
      },
    ]);
    memory.seed("politicalGroupContributions", [
      {
        _id: new ObjectId(),
        groupId: playerGroupId,
        countryId: "US",
        contributorKind: "character",
        contributorId: departingHeadId,
        contributorName: "Departing",
        totalContributed: 1000,
        lastContributionTurn: 1,
        lastContributionAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId: playerGroupId,
        countryId: "US",
        contributorKind: "character",
        contributorId: remainingMemberId,
        contributorName: "Remaining",
        totalContributed: 500,
        lastContributionTurn: 1,
        lastContributionAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("politicalGroupHeadVotes", [
      {
        _id: new ObjectId(),
        groupId: playerGroupId,
        countryId: "US",
        voterKind: "character",
        voterId: remainingMemberId,
        candidateCharacterId: remainingMemberId,
        updatedTurn: 1,
        updatedAt: now,
      },
    ]);

    const db = memory as unknown as Db;
    await leavePoliticalGroup(
      db,
      { _id: chairId, name: "Chair", countryId: "US" } as never,
      partyGroupId
    );
    const partyAfter = (await memory
      .collection("politicalGroups")
      .findOne({ _id: partyGroupId })) as { headCharacterId?: ObjectId | null } | null;
    expect(partyAfter?.headCharacterId?.toString()).toBe(chairId.toString());

    await leavePoliticalGroup(
      db,
      { _id: departingHeadId, name: "Departing", countryId: "US" } as never,
      playerGroupId
    );
    const playerAfter = (await memory
      .collection("politicalGroups")
      .findOne({ _id: playerGroupId })) as { headCharacterId?: ObjectId | null } | null;
    expect(playerAfter?.headCharacterId?.toString()).toBe(remainingMemberId.toString());
  });

  it("enforces legislated PAC contribution caps, per-cycle caps, and funding-source bans", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const donorId = new ObjectId();
    const corpId = new ObjectId();
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 10,
        pacContributionLawsByCountry: {
          US: {
            minContributionAnchor: 500,
            maxContributionAnchor: 50_000,
            perCycleContributionCapAnchor: 60_000,
            allowPersonalPacContributions: true,
            allowCampaignFundPacContributions: false,
            allowCorporatePacContributions: false,
          },
        },
      },
    ]);
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:law-enforced",
        name: "Reform PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        headCharacterId: donorId,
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
        _id: donorId,
        name: "Donor",
        countryId: "US",
        currencyBalances: { campaign: 100_000, personal: { USD: 100_000 } },
        funds: 100_000,
        cashOnHand: 100_000,
        actions: 5,
      },
    ]);
    memory.seed("corporations", [
      {
        _id: corpId,
        name: "MegaCorp",
        countryId: "US",
        ceoId: donorId,
        ceoType: "character",
        liquidCapital: 500_000,
      },
    ]);
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: donorId,
        characterName: "Donor",
        joinedTurn: 1,
        joinedAt: now,
      },
    ]);

    const db = memory as unknown as Db;
    const donor = { _id: donorId, name: "Donor", countryId: "US" as const };

    // Campaign-fund giving is banned by national law
    await expect(
      contributeToPoliticalGroup(db, donor as never, groupId, {
        contributor: "character",
        fundingSource: "campaign",
        amount: 5000,
      })
    ).rejects.toThrow("Campaign-fund contributions to political groups are prohibited");

    // Corporate giving is banned by national law
    await expect(
      contributeToPoliticalGroup(db, donor as never, groupId, {
        contributor: "corporation",
        corporationId: corpId.toHexString(),
        amount: 5000,
      })
    ).rejects.toThrow("Corporate contributions to political groups are prohibited");

    // Bulk personal wealth contribution up to single cap succeeds in one transaction
    await contributeToPoliticalGroup(db, donor as never, groupId, {
      contributor: "character",
      fundingSource: "personal",
      amount: 45_000,
    });
    const afterChar = (await memory.collection("characters").findOne({ _id: donorId })) as {
      currencyBalances?: { personal?: { USD?: number } };
    } | null;
    expect(afterChar?.currencyBalances?.personal?.USD).toBe(55_000);

    // Second contribution pushing past the 60,000 per-cycle cap is rejected
    await expect(
      contributeToPoliticalGroup(db, donor as never, groupId, {
        contributor: "character",
        fundingSource: "personal",
        amount: 20_000,
      })
    ).rejects.toThrow("Per-cycle contribution cap exceeded");
  });

  it("bars a recent officeholder from giving until the cooling-off period ends", async () => {
    const memory = createInMemoryDb();
    const groupId = new ObjectId();
    const donorId = new ObjectId();
    memory.seed("gameState", [
      { _id: "current", pacContributionLawsByCountry: { US: { coolingOffTurns: 24 } } },
    ]);
    memory.seed("politicalGroups", [{ _id: groupId, name: "PAC", countryId: "US", treasury: 0 }]);
    memory.seed("characters", [
      {
        _id: donorId,
        name: "Former Senator",
        countryId: "US",
        currentOffice: null,
        currencyBalances: { campaign: 100_000 },
        funds: 100_000,
        careerHistory: [
          { type: "left_office", officeLabel: "US Senate", turn: 1, date: new Date() },
        ],
      },
    ]);
    memory.seed("politicalGroupMemberships", [
      { _id: new ObjectId(), groupId, countryId: "US", characterId: donorId },
    ]);
    await expect(
      contributeToPoliticalGroup(
        memory as unknown as Db,
        { _id: donorId, name: "Former Senator", countryId: "US" } as never,
        groupId,
        { contributor: "character", fundingSource: "campaign", amount: 5000 }
      )
    ).rejects.toThrow("until turn 25");
    expect(memory.collection("politicalGroups").docs[0].treasury).toBe(0);
  });
});
