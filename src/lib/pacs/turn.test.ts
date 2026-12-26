import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/pacs/pricing", () => ({
  loadPacPriceContext: vi.fn(async () => ({
    rates: { USD: 1 },
    preset: "2019-default",
    priceLevel: 1,
  })),
  pacLocalPerAnchor: vi.fn(() => 1),
}));

vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTxBulk: vi.fn(async () => undefined),
  loadTxThresholds: vi.fn(async () => ({})),
}));

vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  withSessionDb: (db: Db, work: (db: Db) => Promise<unknown>) => work(db),
}));

import { processPoliticalGroupsTurn } from "./turn";
import { billSwayVoteForTarget } from "./commands/sway";
import { PAC_CONTRIBUTION_CYCLE_TURNS } from "./rules/contributionLaws";

function baseGroup(overrides: Record<string, unknown>) {
  const now = new Date("2026-01-01T00:00:00Z");
  return {
    _id: new ObjectId(),
    sourceKey: `test:${new ObjectId().toHexString()}`,
    name: "Test Group",
    countryId: "US",
    kind: "player",
    policyArea: "business",
    treasury: 0,
    actionBudget: 10,
    disbursementPct: 0,
    scrutiny: 0,
    restrictedUntilTurn: null,
    unallocatedReceipts: 0,
    raceSpend: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("processPoliticalGroupsTurn", () => {
  it("collects recurring corporate donations and disburses pro-rata to player donors", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-02T00:00:00Z");
    const groupId = new ObjectId();
    const corpId = new ObjectId();
    const playerId = new ObjectId();
    memory.seed("gameState", [{ _id: "current", currentTurn: 2, preset: "2019-default" }]);
    memory.seed("gameConfig", [{ _id: "default", campaignEraPriceLevelEnabled: false }]);
    memory.seed("politicalGroups", [
      baseGroup({
        _id: groupId,
        sourceKey: "player:test-disburse",
        name: "Disbursement Group",
        treasury: 100,
        disbursementPct: 0.5,
      }),
    ]);
    memory.seed("characters", [
      {
        _id: playerId,
        name: "Player One",
        currencyBalances: { campaign: 0 },
        funds: 0,
      },
    ]);
    memory.seed("corporations", [
      {
        _id: corpId,
        name: "Donor Corp",
        liquidCapital: 500,
        countryId: "US",
        ceoId: new ObjectId(),
        ceoType: "character",
      },
    ]);
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        characterId: playerId,
        characterName: "Player One",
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
        contributorId: playerId,
        contributorName: "Player One",
        totalContributed: 100,
        lastContributionTurn: 1,
        lastContributionAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("politicalCorporationTargets", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        groupId,
        countryId: "US",
        mode: "fixed",
        amount: 100,
        percent: 0,
        createdByCharacterId: new ObjectId(),
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const result = await processPoliticalGroupsTurn(memory as unknown as Db, 2, now);
    expect(result.autoContributions).toBe(1);
    expect(result.payoutCount).toBe(1);
    expect(await processPoliticalGroupsTurn(memory as unknown as Db, 2, now)).toEqual(result);

    const group = (await memory.collection("politicalGroups").findOne({ _id: groupId })) as {
      treasury?: number;
      unallocatedReceipts?: number;
    } | null;
    expect(group?.treasury).toBe(150);
    expect(group?.unallocatedReceipts).toBe(0);

    const corp = (await memory.collection("corporations").findOne({ _id: corpId })) as {
      liquidCapital?: number;
    } | null;
    expect(corp?.liquidCapital).toBe(400);
    const player = (await memory.collection("characters").findOne({ _id: playerId })) as {
      currencyBalances?: { campaign?: number };
    } | null;
    expect(player?.currencyBalances?.campaign).toBe(50);

    const corpContribution = await memory.collection("politicalGroupContributions").findOne({
      groupId,
      contributorKind: "corporation",
      contributorId: corpId,
    });
    expect(corpContribution?.totalContributed).toBe(100);

    const ledger = (await memory
      .collection("politicalGroupLedger")
      .find({ groupId })
      .toArray()) as Array<{ direction: string; amount: number; type?: string }>;
    const net = ledger.reduce(
      (sum, entry) => sum + (entry.direction === "credit" ? entry.amount : -entry.amount),
      0
    );
    expect(net).toBe(50);
    expect(ledger.some((entry) => entry.type === "contribution")).toBe(true);
    expect(ledger.some((entry) => entry.type === "disbursement")).toBe(true);
  });

  it("records aligned NPP company support against the corporation, not its CEO", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-02T00:00:00Z");
    const groupId = new ObjectId();
    const corpId = new ObjectId();
    const ceoId = new ObjectId();
    memory.seed("gameState", [{ _id: "current", currentTurn: 2, preset: "2019-default" }]);
    memory.seed("gameConfig", [{ _id: "default", campaignEraPriceLevelEnabled: false }]);
    memory.seed("politicalGroups", [
      baseGroup({
        _id: groupId,
        sourceKey: "established:us:test-manufacturers",
        name: "Manufacturers Council",
        kind: "established",
        alignedSectorTypes: ["manufacturing"],
      }),
    ]);
    memory.seed("corporations", [
      {
        _id: corpId,
        name: "NPP Precision Works",
        liquidCapital: 5000,
        countryId: "US",
        ceoId,
        ceoType: "npp",
      },
    ]);
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        sectorType: "manufacturing",
      },
    ]);

    const result = await processPoliticalGroupsTurn(memory as unknown as Db, 2, now);
    expect(result.alignedNppIncome).toBeGreaterThan(0);

    const ledger = (await memory
      .collection("politicalGroupLedger")
      .find({ groupId, type: "npp_affiliate_income" })
      .toArray()) as Array<{
      actorKind?: string;
      actorId?: ObjectId;
      actorName?: string;
    }>;
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.actorKind).toBe("corporation");
    expect(ledger[0]?.actorId?.toString()).toBe(corpId.toString());
    expect(ledger[0]?.actorName).toBe("NPP Precision Works");
  });

  it("skips npp_affiliate_income when corporate PAC contributions are disallowed", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-02T00:00:00Z");
    const groupId = new ObjectId();
    const corpId = new ObjectId();
    const ceoId = new ObjectId();
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 2,
        preset: "2019-default",
        pacContributionLawsByCountry: {
          US: { allowCorporatePacContributions: false },
        },
      },
    ]);
    memory.seed("gameConfig", [{ _id: "default", campaignEraPriceLevelEnabled: false }]);
    memory.seed("politicalGroups", [
      baseGroup({
        _id: groupId,
        sourceKey: "established:us:test-banned-npp",
        name: "Manufacturers Council",
        kind: "established",
        alignedSectorTypes: ["manufacturing"],
      }),
    ]);
    memory.seed("corporations", [
      {
        _id: corpId,
        name: "NPP Precision Works",
        liquidCapital: 5000,
        countryId: "US",
        ceoId,
        ceoType: "npp",
      },
    ]);
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        sectorType: "manufacturing",
      },
    ]);

    const result = await processPoliticalGroupsTurn(memory as unknown as Db, 2, now);
    expect(result.alignedNppIncome).toBe(0);

    const ledger = await memory
      .collection("politicalGroupLedger")
      .find({ groupId, type: "npp_affiliate_income" })
      .toArray();
    expect(ledger).toHaveLength(0);

    const corp = (await memory.collection("corporations").findOne({ _id: corpId })) as {
      liquidCapital?: number;
    } | null;
    expect(corp?.liquidCapital).toBe(5000);
  });

  it("enforces maxContributionAnchor and rolling perCycleContributionCapAnchor on recurring corporate targets", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-02T00:00:00Z");
    const currentTurn = 120;
    const groupIdA = new ObjectId();
    const groupIdB = new ObjectId();
    const corpId = new ObjectId();
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn,
        preset: "2019-default",
        pacContributionLawsByCountry: {
          US: {
            maxContributionAnchor: 1000,
            perCycleContributionCapAnchor: 1500,
            allowCorporatePacContributions: true,
          },
        },
      },
    ]);
    memory.seed("gameConfig", [{ _id: "default", campaignEraPriceLevelEnabled: false }]);
    memory.seed("politicalGroups", [
      baseGroup({ _id: groupIdA, sourceKey: "player:test-cap-a", name: "Cap Group A" }),
      baseGroup({ _id: groupIdB, sourceKey: "player:test-cap-b", name: "Cap Group B" }),
    ]);
    memory.seed("corporations", [
      {
        _id: corpId,
        name: "Capped Donor Corp",
        liquidCapital: 1_000_000,
        countryId: "US",
        ceoId: new ObjectId(),
        ceoType: "character",
      },
    ]);
    // 200 inside the rolling cycle window counts; 900 outside the window does not.
    memory.seed("politicalGroupLedger", [
      {
        _id: new ObjectId(),
        groupId: groupIdA,
        countryId: "US",
        turn: currentTurn - PAC_CONTRIBUTION_CYCLE_TURNS + 1,
        type: "contribution",
        direction: "credit",
        amount: 200,
        actorKind: "corporation",
        actorId: corpId,
        actorName: "Capped Donor Corp",
        createdAt: now,
      },
      {
        _id: new ObjectId(),
        groupId: groupIdA,
        countryId: "US",
        turn: currentTurn - PAC_CONTRIBUTION_CYCLE_TURNS,
        type: "contribution",
        direction: "credit",
        amount: 900,
        actorKind: "corporation",
        actorId: corpId,
        actorName: "Capped Donor Corp",
        createdAt: now,
      },
    ]);
    // Both targets ask for 2000 (below corpTargetMaxAnchor 5000, above maxContributionAnchor 1000).
    // With 200 already used in the 1500 cycle cap, remaining cycle budget is 1300:
    // first target gets clamped to 1000 (single-tx max), second gets the remaining 300.
    memory.seed("politicalCorporationTargets", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        groupId: groupIdA,
        countryId: "US",
        mode: "fixed",
        amount: 2000,
        percent: 0,
        createdByCharacterId: new ObjectId(),
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: new ObjectId(),
        corporationId: corpId,
        groupId: groupIdB,
        countryId: "US",
        mode: "fixed",
        amount: 2000,
        percent: 0,
        createdByCharacterId: new ObjectId(),
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const result = await processPoliticalGroupsTurn(memory as unknown as Db, currentTurn, now);
    expect(result.autoContributions).toBe(2);

    const newEntries = (await memory
      .collection("politicalGroupLedger")
      .find({ turn: currentTurn, type: "contribution", actorKind: "corporation", actorId: corpId })
      .toArray()) as Array<{ groupId: ObjectId; amount: number }>;
    const byGroup = new Map(newEntries.map((row) => [row.groupId.toString(), row.amount]));
    expect(byGroup.get(groupIdA.toString())).toBe(1000);
    expect(byGroup.get(groupIdB.toString())).toBe(300);

    const corp = (await memory.collection("corporations").findOne({ _id: corpId })) as {
      liquidCapital?: number;
    } | null;
    expect(corp?.liquidCapital).toBe(1_000_000 - 1300);
  });

  it("settles conditional and upfront sway outcomes, refunds failures, and moves relationships", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-02T00:00:00Z");
    const groupId = new ObjectId();
    const billId = new ObjectId();
    const playerA = new ObjectId();
    const playerB = new ObjectId();
    const nppId = new ObjectId();
    memory.seed("gameState", [{ _id: "current", currentTurn: 2, preset: "2019-default" }]);
    memory.seed("gameConfig", [{ _id: "default", campaignEraPriceLevelEnabled: false }]);
    memory.seed("politicalGroups", [
      baseGroup({
        _id: groupId,
        sourceKey: "player:test-sway",
        name: "Sway Group",
        treasury: 1000,
      }),
    ]);
    memory.seed("characters", [
      { _id: playerA, name: "Player A", currencyBalances: { campaign: 0 }, funds: 0 },
      { _id: playerB, name: "Player B", currencyBalances: { campaign: 0 }, funds: 0 },
    ]);
    memory.seed("npps", [{ _id: nppId, name: "NPP One", funds: 0 }]);
    memory.seed("bills", [
      {
        _id: billId,
        title: "Test Bill",
        status: "active",
        countryId: "US",
        currentChamber: "house",
        votingEndsOnTurn: 2,
        votes: {
          [playerA.toString()]: "for",
          [playerB.toString()]: "against",
          [`npp_${nppId.toString()}`]: "against",
        },
        otherChamberVotes: {},
        vetoOverrideVotes: {},
      },
    ]);
    const createdBy = new ObjectId();
    memory.seed("billSwayOffers", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        billId,
        targetKind: "character",
        targetId: playerA,
        targetName: "Player A",
        ballotField: "votes",
        direction: "for",
        mode: "conditional",
        amount: 200,
        anchorAmount: 200,
        force: 1,
        status: "active",
        createdByCharacterId: createdBy,
        createdTurn: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        billId,
        targetKind: "character",
        targetId: playerB,
        targetName: "Player B",
        ballotField: "votes",
        direction: "for",
        mode: "conditional",
        amount: 300,
        anchorAmount: 300,
        force: 1,
        status: "active",
        createdByCharacterId: createdBy,
        createdTurn: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        billId,
        targetKind: "npp",
        targetId: nppId,
        targetName: "NPP One",
        ballotField: "votes",
        direction: "for",
        mode: "upfront",
        amount: 100,
        anchorAmount: 100,
        force: 1,
        status: "active",
        createdByCharacterId: createdBy,
        createdTurn: 1,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const result = await processPoliticalGroupsTurn(memory as unknown as Db, 2, now);
    expect(result.offersResolved).toBe(3);
    expect(result.refunded).toBe(300);

    const group = (await memory.collection("politicalGroups").findOne({ _id: groupId })) as {
      treasury?: number;
    } | null;
    expect(group?.treasury).toBe(1300);

    const charA = (await memory.collection("characters").findOne({ _id: playerA })) as {
      currencyBalances?: { campaign?: number };
    } | null;
    expect(charA?.currencyBalances?.campaign).toBe(200);
    const charB = (await memory.collection("characters").findOne({ _id: playerB })) as {
      currencyBalances?: { campaign?: number };
    } | null;
    expect(charB?.currencyBalances?.campaign ?? 0).toBe(0);
    const npp = (await memory.collection("npps").findOne({ _id: nppId })) as {
      funds?: number;
    } | null;
    expect(npp?.funds ?? 0).toBe(0);

    const offers = (await memory
      .collection("billSwayOffers")
      .find({ groupId })
      .toArray()) as Array<{ targetId: ObjectId; status: string }>;
    expect(offers.find((offer) => offer.targetId.equals(playerA))?.status).toBe("completed");
    expect(offers.find((offer) => offer.targetId.equals(playerB))?.status).toBe("refunded");
    expect(offers.find((offer) => offer.targetId.equals(nppId))?.status).toBe("broken");

    const relationships = (await memory
      .collection("politicalGroupRelationships")
      .find({ groupId })
      .toArray()) as Array<{ targetId: ObjectId; score: number }>;
    const scoreFor = (id: ObjectId) => relationships.find((row) => row.targetId.equals(id))?.score;
    expect(scoreFor(playerA)).toBe(55);
    expect(scoreFor(playerB)).toBe(40);
    expect(scoreFor(nppId)).toBe(25);

    const ledger = (await memory
      .collection("politicalGroupLedger")
      .find({ groupId })
      .toArray()) as Array<{ type: string; amount: number }>;
    expect(ledger).toHaveLength(1);
    expect(ledger[0].type).toBe("sway_refund");
    expect(ledger[0].amount).toBe(300);
  });

  it("waits for the named ballot to close before settling a recorded vote", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-02T00:00:00Z");
    const groupId = new ObjectId();
    const billId = new ObjectId();
    const playerId = new ObjectId();
    const createdBy = new ObjectId();
    memory.seed("gameState", [{ _id: "current", currentTurn: 2, preset: "2019-default" }]);
    memory.seed("gameConfig", [{ _id: "default", campaignEraPriceLevelEnabled: false }]);
    memory.seed("politicalGroups", [
      baseGroup({
        _id: groupId,
        sourceKey: "player:test-ballot-wait",
        name: "Wait Group",
        treasury: 1000,
      }),
    ]);
    memory.seed("characters", [
      { _id: playerId, name: "Player A", currencyBalances: { campaign: 0 }, funds: 0 },
    ]);
    memory.seed("bills", [
      {
        _id: billId,
        title: "Ballot Bill",
        status: "active",
        countryId: "US",
        currentChamber: "house",
        votingEndsOnTurn: 5,
        votes: { [playerId.toString()]: "for" },
        otherChamberVotes: {},
        vetoOverrideVotes: {},
      },
    ]);
    memory.seed("billSwayOffers", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        billId,
        targetKind: "character",
        targetId: playerId,
        targetName: "Player A",
        ballotField: "votes",
        direction: "for",
        mode: "conditional",
        amount: 200,
        anchorAmount: 200,
        force: 1,
        status: "active",
        createdByCharacterId: createdBy,
        createdTurn: 1,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const early = await processPoliticalGroupsTurn(memory as unknown as Db, 2, now);
    expect(early.offersResolved).toBe(0);
    const earlyChar = (await memory.collection("characters").findOne({ _id: playerId })) as {
      currencyBalances?: { campaign?: number };
    } | null;
    expect(earlyChar?.currencyBalances?.campaign ?? 0).toBe(0);
    const earlyGroup = (await memory.collection("politicalGroups").findOne({ _id: groupId })) as {
      treasury?: number;
    } | null;
    expect(earlyGroup?.treasury).toBe(1000);

    await memory.collection("bills").updateOne({ _id: billId }, { $set: { votingEndsOnTurn: 3 } });
    const settled = await processPoliticalGroupsTurn(
      memory as unknown as Db,
      3,
      new Date("2026-01-03T00:00:00Z")
    );
    expect(settled.offersResolved).toBe(1);
    const charAfter = (await memory.collection("characters").findOne({ _id: playerId })) as {
      currencyBalances?: { campaign?: number };
    } | null;
    expect(charAfter?.currencyBalances?.campaign).toBe(200);
    const offers = (await memory
      .collection("billSwayOffers")
      .find({ groupId })
      .toArray()) as Array<{ status: string }>;
    expect(offers[0].status).toBe("completed");
  });

  it("follows current sponsor leadership for sponsored PACs and ignores donor head votes", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-02T00:00:00Z");
    const partyGroupId = new ObjectId();
    const unionGroupId = new ObjectId();
    const chairA = new ObjectId();
    const chairB = new ObjectId();
    const unionOwnerA = new ObjectId();
    const donor = new ObjectId();
    memory.seed("gameState", [{ _id: "current", currentTurn: 2, preset: "2019-default" }]);
    memory.seed("gameConfig", [{ _id: "default", campaignEraPriceLevelEnabled: false }]);
    memory.seed("politicalGroups", [
      baseGroup({
        _id: partyGroupId,
        sourceKey: "party:us:7",
        name: "Party PAC",
        kind: "party",
        sponsorPartyId: "7",
        headCharacterId: chairB,
      }),
      baseGroup({
        _id: unionGroupId,
        sourceKey: `union:${new ObjectId().toHexString()}`,
        name: "Union PAC",
        kind: "union",
        sponsorUnionId: new ObjectId(),
        headCharacterId: donor,
      }),
    ]);
    const partyDoc = await memory.collection("politicalGroups").findOne({ _id: unionGroupId });
    const unionId =
      (partyDoc as { sponsorUnionId?: ObjectId } | null)?.sponsorUnionId ?? new ObjectId();
    memory.seed("politicalParties", [
      {
        _id: new ObjectId(),
        countryId: "US",
        sequentialId: 7,
        chairId: chairA,
        viceChairId: null,
      },
    ]);
    memory.seed("unions", [{ _id: unionId, ownerId: unionOwnerA, ownerType: "character" }]);
    memory.seed("characters", [
      { _id: chairA, name: "Chair A" },
      { _id: chairB, name: "Chair B" },
      { _id: unionOwnerA, name: "Union Owner" },
      { _id: donor, name: "Donor" },
    ]);
    memory.seed("politicalGroupMemberships", [
      {
        _id: new ObjectId(),
        groupId: partyGroupId,
        countryId: "US",
        characterId: donor,
        characterName: "Donor",
        joinedTurn: 1,
        joinedAt: now,
      },
      {
        _id: new ObjectId(),
        groupId: partyGroupId,
        countryId: "US",
        characterId: chairB,
        characterName: "Chair B",
        joinedTurn: 1,
        joinedAt: now,
      },
    ]);
    memory.seed("politicalGroupContributions", [
      {
        _id: new ObjectId(),
        groupId: partyGroupId,
        countryId: "US",
        contributorKind: "character",
        contributorId: donor,
        contributorName: "Donor",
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
        groupId: partyGroupId,
        countryId: "US",
        voterKind: "character",
        voterId: donor,
        candidateCharacterId: donor,
        updatedTurn: 1,
        updatedAt: now,
      },
    ]);

    await processPoliticalGroupsTurn(memory as unknown as Db, 2, now);
    const partyGroupAfter = (await memory
      .collection("politicalGroups")
      .findOne({ _id: partyGroupId })) as { headCharacterId?: ObjectId } | null;
    expect(partyGroupAfter?.headCharacterId?.toString()).toBe(chairA.toString());
    const unionGroupAfter = (await memory
      .collection("politicalGroups")
      .findOne({ _id: unionGroupId })) as { headCharacterId?: ObjectId } | null;
    expect(unionGroupAfter?.headCharacterId?.toString()).toBe(unionOwnerA.toString());

    await memory
      .collection("politicalParties")
      .updateOne({ sequentialId: 7, countryId: "US" }, { $set: { chairId: chairB } });
    await memory.collection("unions").updateOne({ _id: unionId }, { $set: { ownerType: "npp" } });
    await processPoliticalGroupsTurn(memory as unknown as Db, 3, new Date("2026-01-03T00:00:00Z"));
    const partyGroupChanged = (await memory
      .collection("politicalGroups")
      .findOne({ _id: partyGroupId })) as { headCharacterId?: ObjectId } | null;
    expect(partyGroupChanged?.headCharacterId?.toString()).toBe(chairB.toString());
    const unionGroupChanged = (await memory
      .collection("politicalGroups")
      .findOne({ _id: unionGroupId })) as { headCharacterId?: ObjectId | null } | null;
    expect(unionGroupChanged?.headCharacterId ?? null).toBeNull();
  });

  it("reads the final vote only from the ballot named by the offer", () => {
    const playerId = new ObjectId();
    const bill = {
      _id: new ObjectId(),
      status: "active_other",
      votes: { [playerId.toString()]: "against" },
      otherChamberVotes: { [playerId.toString()]: "for" },
      vetoOverrideVotes: {},
    } as never;
    const base = { targetKind: "character" as const, targetId: playerId };
    expect(billSwayVoteForTarget(bill, { ...base, ballotField: "votes" })).toBe("against");
    expect(billSwayVoteForTarget(bill, { ...base, ballotField: "otherChamberVotes" })).toBe("for");
    expect(billSwayVoteForTarget(bill, { ...base, ballotField: "vetoOverrideVotes" })).toBeNull();
  });
});
