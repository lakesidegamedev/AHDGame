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

vi.mock("@/lib/campaignTargeting/adQuote", () => ({
  quoteAdAudience: vi.fn(async () => ({
    enabled: true as const,
    countryId: "US",
    targets: [
      {
        dimension: "race",
        bucket: "white",
        label: "White",
        dimLabel: "Race",
        audienceShare: 0.5,
        eligibleAudience: 100,
        cohesion: 0.5,
        cost: 100,
        currentBonus: 0,
        afterBonus: 0.01,
        exposure: 0,
        maxCount: 50,
        available: true,
      },
    ],
    actionCost: 1,
    currentTurn: 2,
    revision: 0,
    maxCount: 50,
    count: 1,
    stateId: "A",
    forex: true,
    rate: 1,
  })),
}));

import { listPacAdCandidates, purchasePacAd } from "./ads";

function seedAdWorld(memory: ReturnType<typeof createInMemoryDb>) {
  const now = new Date("2026-01-01T00:00:00Z");
  const groupId = new ObjectId();
  const characterId = new ObjectId();
  const electionId = new ObjectId();
  const candidateId = new ObjectId();
  memory.seed("politicalGroups", [
    {
      _id: groupId,
      sourceKey: "player:test-ads",
      name: "Ad Group",
      countryId: "US",
      kind: "player",
      policyArea: "business",
      headCharacterId: characterId,
      treasury: 1000,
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
      _id: characterId,
      name: "Head Player",
      policies: { economic: 0, social: 0 },
      homeState: "A",
      funds: 0,
      currencyBalances: { campaign: 0 },
    },
  ]);
  memory.seed("elections", [
    {
      _id: electionId,
      countryId: "US",
      electionType: "house",
      state: "A",
      status: "active",
      cycle: 1,
    },
  ]);
  memory.seed("electionCandidates", [
    {
      _id: candidateId,
      electionId,
      characterId,
      isNPP: false,
      status: "active",
      targetedAds: [],
      targetedAdsRevision: 0,
    },
  ]);
  return {
    groupId,
    characterId,
    electionId,
    candidateId,
    character: { _id: characterId, name: "Head Player" },
  };
}

it("lists ad candidates with their country-scoped race label", async () => {
  const memory = createInMemoryDb();
  const { groupId, candidateId, electionId } = seedAdWorld(memory);
  await memory
    .collection("politicalGroups")
    .updateOne({ _id: groupId }, { $set: { countryId: "NG" } });
  await memory
    .collection("elections")
    .updateOne({ _id: electionId }, { $set: { countryId: "NG" } });
  expect(await listPacAdCandidates(memory as unknown as Db, groupId)).toEqual([
    expect.objectContaining({
      candidateId: candidateId.toHexString(),
      electionName: "A House of Representatives",
    }),
  ]);
});

describe("purchasePacAd", () => {
  it("debits once and returns duplicate on a retried idempotency key", async () => {
    const memory = createInMemoryDb();
    const world = seedAdWorld(memory);
    const db = memory as unknown as Db;
    const input = {
      candidateId: world.candidateId.toString(),
      stateId: "A",
      dimension: "race",
      bucket: "white",
      count: 1,
      direction: "support" as const,
      idempotencyKey: "ad-key-1",
    };
    const first = await purchasePacAd(db, world.character as never, world.groupId, input);
    expect(first.success).toBe(true);
    expect(first.duplicate).toBeUndefined();
    expect(first.cost).toBe(100);

    const second = await purchasePacAd(db, world.character as never, world.groupId, input);
    expect(second.duplicate).toBe(true);

    const group = (await memory.collection("politicalGroups").findOne({ _id: world.groupId })) as {
      treasury?: number;
      actionBudget?: number;
      raceSpend?: Record<string, number>;
      scrutiny?: number;
    } | null;
    expect(group?.treasury).toBe(900);
    expect(group?.actionBudget).toBe(9);
    expect(group?.raceSpend?.[world.electionId.toString()]).toBe(100);
    const candidate = (await memory
      .collection("electionCandidates")
      .findOne({ _id: world.candidateId })) as { targetedAds?: unknown[] } | null;
    expect(candidate?.targetedAds).toHaveLength(1);
    const ledger = await memory.collection("politicalGroupLedger").find().toArray();
    expect(ledger).toHaveLength(1);
  });

  it("refunds the group when the candidate write fails", async () => {
    const memory = createInMemoryDb();
    const world = seedAdWorld(memory);
    const db = new Proxy(memory as unknown as Db, {
      get(target, prop, receiver) {
        if (prop === "collection") {
          return (name: string, options?: unknown) => {
            const collection = target.collection(name, options as never);
            if (name !== "electionCandidates") return collection;
            return new Proxy(collection, {
              get(colTarget, colProp, colReceiver) {
                if (colProp === "updateOne") {
                  return async () => ({
                    acknowledged: true,
                    matchedCount: 0,
                    modifiedCount: 0,
                    upsertedCount: 0,
                    upsertedId: null,
                  });
                }
                const value = Reflect.get(colTarget, colProp, colReceiver);
                return typeof value === "function" ? value.bind(colTarget) : value;
              },
            });
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(
      purchasePacAd(db, world.character as never, world.groupId, {
        candidateId: world.candidateId.toString(),
        stateId: "A",
        dimension: "race",
        bucket: "white",
        count: 1,
        direction: "support",
        idempotencyKey: "ad-key-fail",
      })
    ).rejects.toThrow();
    const group = (await memory.collection("politicalGroups").findOne({ _id: world.groupId })) as {
      treasury?: number;
      actionBudget?: number;
      raceSpend?: Record<string, number>;
      scrutiny?: number;
    } | null;
    expect(group?.treasury).toBe(1000);
    expect(group?.actionBudget).toBe(10);
    expect(group?.raceSpend?.[world.electionId.toString()] ?? 0).toBe(0);
    expect(group?.scrutiny).toBe(0);
    expect(await memory.collection("politicalGroupLedger").countDocuments({})).toBe(0);
    const candidate = (await memory
      .collection("electionCandidates")
      .findOne({ _id: world.candidateId })) as { targetedAds?: unknown[] } | null;
    expect(candidate?.targetedAds).toEqual([]);
  });
});
