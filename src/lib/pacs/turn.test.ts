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
});
