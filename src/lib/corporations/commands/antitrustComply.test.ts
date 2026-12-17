import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { makeCorporation } from "@/lib/test-utils/factories";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { complyWithAntitrustOrder, selectExcessSectorsForOrder } from "./antitrustComply";
import { pickOrCreateNppCeoForNewCorp } from "@/lib/corporations/subsidiaries/nppCeoSelection";

vi.mock("@/lib/corporations/subsidiaries/nppCeoSelection", () => ({
  pickOrCreateNppCeoForNewCorp: vi.fn(),
}));

describe("selectExcessSectorsForOrder", () => {
  it("picks the minimum smallest sectors to drop below threshold when listing or spinning off", () => {
    const res = selectExcessSectorsForOrder({
      corpSectors: [
        { id: "s1", revenue: 100, bookValueAnchor: 1000 },
        { id: "s2", revenue: 200, bookValueAnchor: 2000 },
        { id: "s3", revenue: 400, bookValueAnchor: 4000 },
      ],
      groupRevenue: 700,
      industryTotalRevenue: 1000,
      thresholdPercent: 50,
      destroysSupply: false,
    });
    // Removing s1 (100) + s2 (200) = 300 -> 400/1000 = 40% < 50%
    expect(res.meetsThresholdAfter).toBe(true);
    expect(res.selected.map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("accounts for shrinking industry denominator when abandoning plants", () => {
    const res = selectExcessSectorsForOrder({
      corpSectors: [
        { id: "s1", revenue: 100, bookValueAnchor: 1000 },
        { id: "s2", revenue: 200, bookValueAnchor: 2000 },
        { id: "s3", revenue: 400, bookValueAnchor: 4000 },
      ],
      groupRevenue: 700,
      industryTotalRevenue: 1000,
      thresholdPercent: 50,
      destroysSupply: true,
    });
    // After s1 (100): 600/900 = 66.7%
    // After s1+s2 (300): 400/700 = 57.1% (still >= 50%!)
    // After s1+s2+s3 (700): 0/300 = 0% < 50%
    expect(res.meetsThresholdAfter).toBe(true);
    expect(res.selected.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
  });

  it("returns empty selection when group is already below threshold", () => {
    const res = selectExcessSectorsForOrder({
      corpSectors: [{ id: "s1", revenue: 100, bookValueAnchor: 1000 }],
      groupRevenue: 400,
      industryTotalRevenue: 1000,
      thresholdPercent: 50,
      destroysSupply: false,
    });
    expect(res.meetsThresholdAfter).toBe(true);
    expect(res.selected).toEqual([]);
  });
});

describe("complyWithAntitrustOrder", () => {
  function setup(groupRevenue: number) {
    const userId = new ObjectId();
    const order = {
      reviewId: new ObjectId(),
      sectorType: "energy" as const,
      countryId: "JP",
      thresholdPercent: 50,
      dueTurn: 726,
    };
    const parent = makeCorporation({ userId, pendingDivestiture: order });
    const child = makeCorporation({
      totalShares: 100,
      shareholders: [{ corporationId: parent._id, shares: 100 }],
    });
    const rival = makeCorporation();
    const sector = (corporationId: ObjectId, revenue: number) => ({
      _id: new ObjectId(),
      corporationId,
      countryId: "JP",
      stateId: "TOH",
      sectorType: "energy",
      revenue,
    });
    const childSite = sector(child._id, groupRevenue);
    const ownZeroRevenueSite = sector(parent._id, 0);
    const db = createInMemoryDb();
    db.seed("corporations", [{ ...parent }, { ...child }, { ...rival }]);
    db.seed("corporateSectors", [
      childSite,
      ownZeroRevenueSite,
      sector(rival._id, 100 - groupRevenue),
    ]);
    return {
      db,
      order,
      childSite,
      ownZeroRevenueSite,
      parent,
      run: (mode: "list_for_sale" | "abandon" | "spin_off_local_gov") =>
        complyWithAntitrustOrder(db as unknown as Db, parent, userId, null, mode, 714, new Date()),
    };
  }

  it.each(["list_for_sale", "abandon", "spin_off_local_gov"] as const)(
    "refuses %s without discharging the order when only a subsidiary has market share",
    async (mode) => {
      const { db, order, childSite, ownZeroRevenueSite, parent, run } = setup(96);
      // On the historical market there is no directly held site at all.
      await db.collection("corporateSectors").deleteOne({ _id: ownZeroRevenueSite._id });
      expect(await run(mode)).toMatchObject({ ok: false, status: 409 });
      expect(
        db.collection("corporations").docs.find((d) => String(d._id) === String(parent._id))
      ).toMatchObject({ pendingDivestiture: order });
      expect(db.collection("corporateSectors").docs).toContainEqual(childSite);
    }
  );

  it("gives the host country's National Corporation the 20% spin-off stake, not the CEO", async () => {
    const { db, parent, childSite, ownZeroRevenueSite, run } = setup(0);
    const nationalCorp = makeCorporation({
      countryId: "JP",
      countryOwnerId: "JP",
      isPrimaryNationalCorporation: true,
    });
    const ceoId = new ObjectId();
    vi.mocked(pickOrCreateNppCeoForNewCorp).mockResolvedValueOnce(ceoId);
    await db.collection("corporations").insertOne({ ...nationalCorp });
    db.seed("gameState", [{ _id: "current", currentTurn: 714 }]);
    await db
      .collection("corporateSectors")
      .updateOne({ _id: ownZeroRevenueSite._id }, { $set: { revenue: 200 } });

    const result = await run("spin_off_local_gov");
    expect(result).toMatchObject({ ok: true, affectedCount: 1, cleared: true });
    if (!result.ok || !result.spunOffCorporationId) throw new Error("Missing spin-off ID");
    const newId = new ObjectId(result.spunOffCorporationId);
    const spinOff = await db.collection("corporations").findOne({ _id: newId });
    const totalShares = Number(spinOff?.totalShares);
    expect(totalShares).toBeGreaterThan(0);
    expect(spinOff).toMatchObject({ countryId: "JP", ceoId, ceoType: "npp" });
    expect(spinOff?.shareholders).toEqual([
      { corporationId: nationalCorp._id, shares: Math.round(totalShares * 0.2) },
    ]);
    expect(spinOff?.publicFloat).toBe(totalShares - Math.round(totalShares * 0.2));
    expect(spinOff).not.toHaveProperty("countryOwnerId");
    expect(
      await db.collection("corporateSectors").findOne({ _id: ownZeroRevenueSite._id })
    ).toMatchObject({ corporationId: newId });
    expect(await db.collection("corporateSectors").findOne({ _id: childSite._id })).toMatchObject({
      corporationId: childSite.corporationId,
    });
    expect(await db.collection("corporations").findOne({ _id: parent._id })).not.toHaveProperty(
      "pendingDivestiture"
    );
  });

  it("keeps a zero-revenue site when closing it cannot help satisfy the order", async () => {
    const { db, ownZeroRevenueSite, run } = setup(96);
    expect(await run("abandon")).toMatchObject({ ok: false, status: 409 });
    expect(db.collection("corporateSectors").docs).toContainEqual(ownZeroRevenueSite);
  });

  it("still clears an order when the group's measured share is already below the threshold", async () => {
    const { db, parent, run } = setup(49);
    expect(await run("abandon")).toMatchObject({ ok: true, affectedCount: 0, cleared: true });
    expect(
      db.collection("corporations").docs.find((d) => String(d._id) === String(parent._id))
    ).not.toHaveProperty("pendingDivestiture");
  });
});
