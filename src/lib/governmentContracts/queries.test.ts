import { describe, it, expect } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { awardedBoardSummary, listGovernmentTenders, tenderView } from "./queries";
import type { GovernmentTender } from "./types";

describe("public tender response", () => {
  it.each(["awarding", "awarded"] as const)(
    "does not expose private preparation while %s",
    async (status) => {
      const t = {
        _id: "tender",
        countryId: "US",
        status,
        closesTurn: 2,
        awardDeadlineTurn: 8,
        terms: { type: "defence" },
        bids: {},
        bidHistory: [],
        publishedBy: "private-publisher",
        awardAttemptId: "private-attempt",
        awardLeaseKey: "private-lease",
        preparedDefenseLine: 123,
        preparedStateOwned: true,
        awardSelfDealing: { ministerCharacterId: "private-character" },
        preparedDefence: {
          selfDealing: {
            ministerCharacterId: "private-character",
            ministerName: "Public minister",
            favorabilityPenalty: 2,
          },
        },
      } as unknown as GovernmentTender;
      const view = await tenderView({} as Db, t, 3);
      const json = JSON.stringify(view);
      expect(json).not.toContain("private-");
      for (const key of [
        "preparedDefence",
        "preparedDefenseLine",
        "preparedStateOwned",
        "awardSelfDealing",
        "awardLeaseKey",
        "awardAttemptId",
      ])
        expect(view).not.toHaveProperty(key);
      expect(view.selfDealing).toEqual(
        status === "awarded"
          ? { ministerName: "Public minister", favorabilityPenalty: 2 }
          : undefined
      );
    }
  );
});

describe("awarded board listing", () => {
  it("ranks every award by signed contract value, including awards past the first page", async () => {
    const db = createMockDb();
    const acme = new ObjectId(),
      borealis = new ObjectId(),
      legacy = new ObjectId();
    const acmeContract = new ObjectId(),
      borealisContract = new ObjectId(),
      legacyContract = new ObjectId();
    const tender = (id: string, contract: ObjectId, winner: string | undefined, turn: number) => ({
      _id: id,
      countryId: "US",
      title: `Order ${id}`,
      terms: { type: "defence", component: "rifles", lots: 10, grade: 1, maximumPricePerLot: 200 },
      status: "awarded",
      contractId: contract.toHexString(),
      winningCorporationId: winner,
      reservedAmount: 999_999,
      publishedTurn: turn,
      awardedTurn: turn,
      updatedAt: new Date(0),
    });
    db.collection("governmentTenders")
      .find()
      .toArray.mockResolvedValue([
        tender("t1", acmeContract, acme.toHexString(), 4),
        tender("t2", borealisContract, borealis.toHexString(), 5),
        tender("t3", legacyContract, undefined, 6),
      ]);
    db.collection("defenceContracts")
      .find()
      .toArray.mockResolvedValue([
        { _id: acmeContract, corporationId: acme, lotsOrdered: 10, pricePerLot: 90 },
        { _id: borealisContract, corporationId: borealis, lotsOrdered: 5, pricePerLot: 100 },
        { _id: legacyContract, corporationId: legacy, lotsOrdered: 2, pricePerLot: 200 },
      ]);
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([
        { _id: acme, name: "Acme Arms" },
        { _id: borealis, name: "Borealis Works" },
        { _id: legacy, name: "Legacy Foundry" },
      ]);

    const summary = await awardedBoardSummary(db as unknown as Db, "US");

    expect(summary.awardedCount).toBe(3);
    expect(summary.contractors).toEqual([
      { corporationId: acme.toHexString(), name: "Acme Arms", value: 900, orders: 1 },
      { corporationId: borealis.toHexString(), name: "Borealis Works", value: 500, orders: 1 },
      { corporationId: legacy.toHexString(), name: "Legacy Foundry", value: 400, orders: 1 },
    ]);
  });
  it("carries the public declared interest but not the minister's character id", async () => {
    const db = createMockDb();
    const corporationId = new ObjectId();
    const tender = {
      _id: "tender",
      countryId: "US",
      title: "Rifle order",
      description: "",
      terms: { type: "defence", component: "rifles", lots: 10, grade: 1, maximumPricePerLot: 100 },
      issuerLevel: "national",
      publishedBy: "publisher",
      publishedTurn: 3,
      closesTurn: 4,
      awardDeadlineTurn: 8,
      status: "awarded",
      bids: {},
      revision: 1,
      contractId: "contract",
      reservedAmount: 1_000,
      winningCorporationId: corporationId.toHexString(),
      awardSelfDealing: {
        basis: "owner",
        stakeShare: 0.4,
        ministerCharacterId: "private-character",
        ministerName: "Public minister",
        favorabilityPenalty: 2,
      },
      updatedAt: new Date(0),
    } as unknown as GovernmentTender;
    db.collection("governmentTenders").find().toArray.mockResolvedValue([tender]);
    db.collection("governmentTenders").countDocuments.mockResolvedValue(1);
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([{ _id: corporationId, name: "Acme Arms" }]);

    const listing = await listGovernmentTenders(
      db as unknown as Db,
      "US",
      "awarded",
      undefined,
      1,
      9
    );

    expect(listing.tenders[0]).toMatchObject({
      winningCorporationName: "Acme Arms",
      selfDealing: { ministerName: "Public minister", favorabilityPenalty: 2 },
    });
    expect(JSON.stringify(listing)).not.toContain("private-character");
    expect(listing.tenders[0]).not.toHaveProperty("awardSelfDealing");
    expect(listing.awardedSummary?.contractors[0]).toMatchObject({ name: "Acme Arms" });
  });
  it("counts contracts signed before tenders when the country has no awarded tenders", async () => {
    const db = createMockDb();
    const acme = new ObjectId();
    const contract = new ObjectId();
    const minister = new ObjectId();
    db.collection("governmentTenders").find().toArray.mockResolvedValue([]);
    db.collection("defenceContracts")
      .find()
      .toArray.mockResolvedValue([
        {
          _id: contract,
          countryId: "US",
          corporationId: acme,
          lotsOrdered: 4,
          pricePerLot: 250,
          awardedTurn: 7,
          status: "active",
          programmeName: "Rifle order",
          selfDealing: {
            basis: "owner",
            stakeShare: 0.5,
            ministerCharacterId: minister,
            ministerName: "Public minister",
            favorabilityPenalty: 2,
          },
        },
      ]);
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([{ _id: acme, name: "Acme Arms" }]);

    const summary = await awardedBoardSummary(db as unknown as Db, "US");

    expect(summary.awardedCount).toBe(1);
    expect(summary.contractors).toEqual([
      { corporationId: acme.toHexString(), name: "Acme Arms", value: 1_000, orders: 1 },
    ]);
    expect(summary.ministerAwards).toEqual([
      {
        tenderId: contract.toHexString(),
        title: "Rifle order",
        corporationId: acme.toHexString(),
        corporationName: "Acme Arms",
        ministerName: "Public minister",
        favorabilityPenalty: 2,
        value: 1_000,
      },
    ]);
    expect(JSON.stringify(summary)).not.toContain(minister.toHexString());
  });
});
