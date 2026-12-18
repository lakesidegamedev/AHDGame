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
});
