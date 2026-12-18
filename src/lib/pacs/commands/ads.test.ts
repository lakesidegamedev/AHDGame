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

import { listPacAdOptions, purchasePacAd, quotePacAds } from "./ads";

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
  expect((await listPacAdOptions(memory as unknown as Db, groupId)).candidates).toEqual([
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

  it("handles null targetedAdsRevision and missing owner policies cleanly", async () => {
    const memory = createInMemoryDb();
    const world = seedAdWorld(memory);
    await memory
      .collection("electionCandidates")
      .updateOne({ _id: world.candidateId }, { $set: { targetedAdsRevision: null } });
    await memory
      .collection("characters")
      .updateOne({ _id: world.characterId }, { $unset: { policies: "" } });

    const db = memory as unknown as Db;
    const quoted = await quotePacAds(db, world.groupId, {
      candidateId: world.candidateId.toString(),
      stateId: "A",
      count: 1,
      direction: "support",
    });
    expect(quoted.raceSpend.spent + quoted.raceSpend.remaining).toBe(quoted.raceSpend.cap);

    const purchased = await purchasePacAd(db, world.character as never, world.groupId, {
      candidateId: world.candidateId.toString(),
      stateId: "A",
      dimension: "race",
      bucket: "white",
      count: 1,
      direction: "support",
    });
    expect(purchased.success).toBe(true);
  });
});

describe("listPacAdOptions", () => {
  it("filters ineligible races/candidates, includes >40 active elections, and exposes presidential states", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const playerId = new ObjectId();
    const nppId = new ObjectId();
    const suspendedId = new ObjectId();

    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:ad-options",
        name: "Options PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        headCharacterId: playerId,
        treasury: 5000,
        actionBudget: 20,
        disbursementPct: 0,
        scrutiny: 0,
        restrictedUntilTurn: null,
        unallocatedReceipts: 0,
        raceSpend: {},
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("states", [
      { _id: "OH", countryId: "US", name: "Ohio" },
      { _id: "IL", countryId: "US", name: "Illinois" },
    ]);
    memory.seed("characters", [
      { _id: playerId, name: "Player Cand", homeState: "OH", policies: { economic: 0, social: 0 } },
      {
        _id: suspendedId,
        name: "Suspended Cand",
        homeState: "OH",
        policies: { economic: 0, social: 0 },
      },
    ]);
    memory.seed("npps", [{ _id: nppId, name: "NPP Cand", homeState: "OH" }]);

    const elections = Array.from({ length: 45 }, (_, idx) => ({
      _id: new ObjectId(),
      countryId: "US",
      electionType: "senate",
      state: "OH",
      status: "active",
      startTurn: 1,
      endTurn: 100,
      cycle: idx + 1,
    }));
    const closedElectionId = new ObjectId();
    const presElectionId = new ObjectId();
    const mismatchElectionId = new ObjectId();
    memory.seed("elections", [
      ...elections,
      {
        _id: closedElectionId,
        countryId: "US",
        electionType: "house",
        state: "OH",
        status: "active",
        startTurn: 1,
        endTurn: 2,
      },
      {
        _id: presElectionId,
        countryId: "US",
        electionType: "president",
        state: "US",
        status: "active",
        startTurn: 1,
        endTurn: 100,
      },
      {
        _id: mismatchElectionId,
        countryId: "US",
        electionType: "governor",
        state: "IL",
        status: "active",
        startTurn: 1,
        endTurn: 100,
      },
    ]);

    const lastElection = elections[44];
    memory.seed("electionCandidates", [
      {
        _id: new ObjectId(),
        electionId: lastElection._id,
        characterId: playerId,
        isNPP: false,
        status: "active",
      },
      {
        _id: new ObjectId(),
        electionId: lastElection._id,
        nppId,
        isNPP: true,
        status: "active",
      },
      {
        _id: new ObjectId(),
        electionId: lastElection._id,
        characterId: suspendedId,
        isNPP: false,
        status: "active",
        campaignSuspended: true,
      },
      {
        _id: new ObjectId(),
        electionId: closedElectionId,
        characterId: playerId,
        isNPP: false,
        status: "active",
      },
      {
        _id: new ObjectId(),
        electionId: presElectionId,
        characterId: playerId,
        isNPP: false,
        status: "active",
      },
      {
        _id: new ObjectId(),
        electionId: mismatchElectionId,
        characterId: playerId,
        isNPP: false,
        status: "active",
      },
    ]);

    const result = await listPacAdOptions(memory as unknown as Db, groupId);
    expect(result.states).toEqual([
      { id: "IL", name: "Illinois" },
      { id: "OH", name: "Ohio" },
    ]);
    // Includes election #45 (player + NPP) and presidential race, excludes suspended, closed, and mismatched state.
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates[0].isNPP).toBe(false);
    expect(result.candidates.some((c) => c.electionId === lastElection._id.toString())).toBe(true);
    expect(result.candidates.some((c) => c.isPresidential && c.stateId === "OH")).toBe(true);
    expect(result.candidates.some((c) => c.candidateName === "Suspended Cand")).toBe(false);
    expect(result.candidates.some((c) => c.electionId === closedElectionId.toString())).toBe(false);
    expect(result.candidates.some((c) => c.electionId === mismatchElectionId.toString())).toBe(
      false
    );
  });
});
