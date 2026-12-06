import { describe, it, expect } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { listGovernmentTenders, tenderView } from "./queries";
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
  });
});
