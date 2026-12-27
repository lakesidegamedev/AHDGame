import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: vi.fn(async () => ({
    currentTurn: 100,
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
  createSwayOffer,
  listGroupSwayOffers,
  listOpenBillsForCountry,
  resolveBillSwayTargets,
  respondToSwayOffer,
} from "./sway";

describe("PAC sway commands", () => {
  it("lists legacy US bills missing countryId and skips bills with closed deadlines", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    memory.seed("gameState", [{ _id: "current", currentTurn: 100, preset: "2019-default" }]);

    const legacyUsBillId = new ObjectId();
    const closedBillId = new ObjectId();
    const ukBillId = new ObjectId();
    memory.seed("bills", [
      {
        _id: legacyUsBillId,
        title: "Legacy US Infrastructure Bill",
        stateId: "federal",
        status: "active",
        currentChamber: "senate",
        votingEndsOnTurn: 120,
        updatedAt: now,
      },
      {
        _id: closedBillId,
        countryId: "US",
        stateId: "federal",
        title: "Expired US Bill",
        status: "active",
        currentChamber: "senate",
        votingEndsOnTurn: 90,
        updatedAt: now,
      },
      {
        _id: ukBillId,
        countryId: "UK",
        stateId: "uk_national",
        title: "UK Energy Act",
        status: "active",
        currentChamber: "commons",
        votingEndsOnTurn: 120,
        updatedAt: now,
      },
    ]);

    const openUsBills = await listOpenBillsForCountry(memory as unknown as Db, "US");
    expect(openUsBills).toHaveLength(1);
    expect(openUsBills[0].billId).toBe(legacyUsBillId.toString());
    expect(openUsBills[0].votingEndsOnTurn).toBe(120);
  });

  it("loads legacy US elected officials missing countryId as sway targets", async () => {
    const memory = createInMemoryDb();
    memory.seed("gameState", [{ _id: "current", currentTurn: 100, preset: "2019-default" }]);
    const senCharId = new ObjectId();
    memory.seed("characters", [{ _id: senCharId, name: "Sen. Legacy" }]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        characterId: senCharId,
        characterName: "Sen. Legacy",
        officeType: "senate",
        party: "Democratic",
        seatsHeld: 1,
      },
    ]);

    const targets = await resolveBillSwayTargets(
      memory as unknown as Db,
      {
        _id: new ObjectId(),
        stateId: "federal",
        status: "active",
        currentChamber: "senate",
        votes: {},
      } as never
    );

    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({
      kind: "character",
      id: senCharId.toString(),
      name: "Sen. Legacy",
      hasVoted: false,
    });
  });

  it("lists group sway offers joined with bill titles including pending player offers", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const billId = new ObjectId();
    const targetId = new ObjectId();

    memory.seed("bills", [{ _id: billId, title: "Clean Grid Act", status: "active" }]);
    memory.seed("billSwayOffers", [
      {
        _id: new ObjectId(),
        groupId,
        countryId: "US",
        billId,
        targetKind: "character",
        targetId,
        targetName: "Sen. Pending",
        direction: "for",
        mode: "conditional",
        amount: 4000,
        anchorAmount: 4000,
        force: 4,
        status: "pending",
        createdByCharacterId: new ObjectId(),
        createdTurn: 99,
        acceptedTurn: null,
        resolvedTurn: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const rows = await listGroupSwayOffers(memory as unknown as Db, groupId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      billId: billId.toString(),
      billTitle: "Clean Grid Act",
      targetName: "Sen. Pending",
      status: "pending",
      amount: 4000,
    });
  });

  it("restores group treasury if offer update fails during non-transactional accept", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const billId = new ObjectId();
    const offerId = new ObjectId();
    const legislatorId = new ObjectId();

    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:rollback",
        name: "Rollback PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        treasury: 10000,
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
    memory.seed("bills", [
      {
        _id: billId,
        countryId: "US",
        stateId: "federal",
        title: "Rollback Bill",
        status: "active",
        currentChamber: "senate",
        votingEndsOnTurn: 120,
      },
    ]);
    memory.seed("billSwayOffers", [
      {
        _id: offerId,
        groupId,
        countryId: "US",
        billId,
        targetKind: "character",
        targetId: legislatorId,
        targetName: "Sen. Race",
        ballotField: "votes",
        direction: "for",
        mode: "conditional",
        amount: 3000,
        anchorAmount: 3000,
        force: 3,
        status: "pending",
        createdByCharacterId: new ObjectId(),
        createdTurn: 99,
        acceptedTurn: null,
        resolvedTurn: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const db = new Proxy(memory as unknown as Db, {
      get(target, prop, receiver) {
        if (prop === "collection") {
          return (name: string, options?: unknown) => {
            const collection = target.collection(name, options as never);
            if (name !== "billSwayOffers") return collection;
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
      respondToSwayOffer(
        db,
        { _id: legislatorId, name: "Sen. Race" } as never,
        billId,
        offerId,
        "accept"
      )
    ).rejects.toThrow(/already been handled/i);

    const groupAfter = (await memory.collection("politicalGroups").findOne({ _id: groupId })) as {
      treasury?: number;
    } | null;
    expect(groupAfter?.treasury).toBe(10000);
  });

  it("does not refund treasury when an upfront credit already landed and only ledger insert fails", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const billId = new ObjectId();
    const offerId = new ObjectId();
    const legislatorId = new ObjectId();

    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:upfront-ledger-fail",
        name: "Upfront PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        treasury: 10000,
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
        _id: legislatorId,
        name: "Sen. Upfront",
        countryId: "US",
        funds: 1000,
        currencyBalances: { campaign: 1000 },
      },
    ]);
    memory.seed("bills", [
      {
        _id: billId,
        countryId: "US",
        stateId: "federal",
        title: "Upfront Bill",
        status: "active",
        currentChamber: "senate",
        votingEndsOnTurn: 120,
      },
    ]);
    memory.seed("billSwayOffers", [
      {
        _id: offerId,
        groupId,
        countryId: "US",
        billId,
        targetKind: "character",
        targetId: legislatorId,
        targetName: "Sen. Upfront",
        ballotField: "votes",
        direction: "for",
        mode: "upfront",
        amount: 3000,
        anchorAmount: 3000,
        force: 3,
        status: "pending",
        createdByCharacterId: new ObjectId(),
        createdTurn: 99,
        acceptedTurn: null,
        resolvedTurn: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const db = new Proxy(memory as unknown as Db, {
      get(target, prop, receiver) {
        if (prop === "collection") {
          return (name: string, options?: unknown) => {
            const collection = target.collection(name, options as never);
            if (name !== "politicalGroupLedger") return collection;
            return new Proxy(collection, {
              get(colTarget, colProp, colReceiver) {
                if (colProp === "insertOne") {
                  return async () => {
                    throw new Error("ledger write failed");
                  };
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
      respondToSwayOffer(
        db,
        { _id: legislatorId, name: "Sen. Upfront" } as never,
        billId,
        offerId,
        "accept"
      )
    ).rejects.toThrow(/ledger write failed/);

    const groupAfter = (await memory.collection("politicalGroups").findOne({ _id: groupId })) as {
      treasury?: number;
    } | null;
    const charAfter = (await memory.collection("characters").findOne({ _id: legislatorId })) as {
      funds?: number;
      currencyBalances?: { campaign?: number };
    } | null;
    const offerAfter = (await memory.collection("billSwayOffers").findOne({ _id: offerId })) as {
      status?: string;
    } | null;
    expect(groupAfter?.treasury).toBe(7000);
    expect(charAfter?.currencyBalances?.campaign ?? charAfter?.funds).toBe(4000);
    expect(offerAfter?.status).toBe("active");
  });

  it("reverts offer to pending and refunds treasury if upfront credit fails before landing", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const billId = new ObjectId();
    const offerId = new ObjectId();
    const missingLegislatorId = new ObjectId();

    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:upfront-credit-fail",
        name: "Refund PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        treasury: 10000,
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
    memory.seed("bills", [
      {
        _id: billId,
        countryId: "US",
        stateId: "federal",
        title: "Missing Target Bill",
        status: "active",
        currentChamber: "senate",
        votingEndsOnTurn: 120,
      },
    ]);
    memory.seed("billSwayOffers", [
      {
        _id: offerId,
        groupId,
        countryId: "US",
        billId,
        targetKind: "character",
        targetId: missingLegislatorId,
        targetName: "Sen. Missing",
        ballotField: "votes",
        direction: "for",
        mode: "upfront",
        amount: 3000,
        anchorAmount: 3000,
        force: 3,
        status: "pending",
        createdByCharacterId: new ObjectId(),
        createdTurn: 99,
        acceptedTurn: null,
        resolvedTurn: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await expect(
      respondToSwayOffer(
        memory as unknown as Db,
        { _id: missingLegislatorId, name: "Sen. Missing" } as never,
        billId,
        offerId,
        "accept"
      )
    ).rejects.toThrow(/Legislator character not found/);

    const groupAfter = (await memory.collection("politicalGroups").findOne({ _id: groupId })) as {
      treasury?: number;
    } | null;
    const offerAfter = (await memory.collection("billSwayOffers").findOne({ _id: offerId })) as {
      status?: string;
    } | null;
    expect(groupAfter?.treasury).toBe(10000);
    expect(offerAfter?.status).toBe("pending");
  });

  it("triggers a regulatory audit fine, approval hit, and wire post when a sway offer crosses scrutiny threshold", async () => {
    const memory = createInMemoryDb();
    const now = new Date("2026-01-01T00:00:00Z");
    const groupId = new ObjectId();
    const headId = new ObjectId();
    const nppId = new ObjectId();
    const billId = new ObjectId();

    memory.seed("gameState", [{ _id: "current", currentTurn: 100, preset: "2019-default" }]);
    memory.seed("politicalGroups", [
      {
        _id: groupId,
        sourceKey: "player:audit-sway",
        name: "Lobby Watch PAC",
        countryId: "US",
        kind: "player",
        policyArea: "business",
        headCharacterId: headId,
        treasury: 10000,
        actionBudget: 10,
        disbursementPct: 0,
        scrutiny: 55,
        restrictedUntilTurn: null,
        unallocatedReceipts: 0,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    memory.seed("characters", [{ _id: headId, name: "PAC Head", favorability: 60 }]);
    memory.seed("npps", [{ _id: nppId, name: "NPP Sen", party: "Democratic" }]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId: "US",
        nppId,
        isNPP: true,
        officeType: "senate",
        party: "Democratic",
        seatsHeld: 1,
      },
    ]);
    memory.seed("bills", [
      {
        _id: billId,
        countryId: "US",
        stateId: "federal",
        title: "Trade Reform Act",
        status: "active",
        currentChamber: "senate",
        votingEndsOnTurn: 120,
        votes: {},
        updatedAt: now,
      },
    ]);

    const { offer, duplicate } = await createSwayOffer(
      memory as unknown as Db,
      { _id: headId, name: "PAC Head" } as never,
      groupId,
      {
        billId: billId.toHexString(),
        targetKind: "npp",
        targetId: nppId.toHexString(),
        direction: "for",
        mode: "conditional",
        amount: 2000,
      }
    );
    expect(duplicate).toBe(false);
    expect(offer.status).toBe("active");

    // 10000 - 2000 offer = 8000 -> 10% fine = 800 -> remaining treasury = 7200
    const groupAfter = (await memory.collection("politicalGroups").findOne({ _id: groupId })) as {
      treasury?: number;
      scrutiny?: number;
      restrictedUntilTurn?: number | null;
    } | null;
    expect(groupAfter?.treasury).toBe(7200);
    expect(groupAfter?.scrutiny).toBe(65);
    expect(groupAfter?.restrictedUntilTurn).toBe(124);

    // 65 vs threshold 60 (excess 5) -> -3 approval penalty
    const headAfter = (await memory.collection("characters").findOne({ _id: headId })) as {
      favorability?: number;
    } | null;
    expect(headAfter?.favorability).toBe(57);

    const ledgerEntries = (await memory
      .collection("politicalGroupLedger")
      .find({})
      .toArray()) as Array<{ type?: string; amount?: number }>;
    expect(ledgerEntries.some((entry) => entry.type === "audit_fine" && entry.amount === 800)).toBe(
      true
    );

    const news = (await memory.collection("newsPosts").find({}).toArray()) as Array<{
      content?: string;
    }>;
    expect(news.some((post) => post.content?.includes("Lobby Watch PAC"))).toBe(true);
  });
});
