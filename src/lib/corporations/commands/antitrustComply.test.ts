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
    db.seed("gameState", [{ _id: "current", currentTurn: 714 }]);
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
    "acts on a controlled subsidiary's sites for %s to discharge the order",
    async (mode) => {
      const { db, order, childSite, ownZeroRevenueSite, parent, run } = setup(96);
      let expectedCleared = true;
      // The order sits on the parent, but only its subsidiary holds the sites.
      await db.collection("corporateSectors").deleteOne({ _id: ownZeroRevenueSite._id });
      if (mode === "spin_off_local_gov") {
        const nationalCorp = makeCorporation({
          countryId: "JP",
          countryOwnerId: "JP",
          isPrimaryNationalCorporation: true,
        });
        vi.mocked(pickOrCreateNppCeoForNewCorp).mockResolvedValueOnce(new ObjectId());
        await db.collection("corporations").insertOne({ ...nationalCorp });
      }
      const result = await run(mode);
      expectedCleared = mode !== "list_for_sale";
      expect(result).toMatchObject({
        ok: true,
        mode,
        affectedCount: 1,
        cleared: expectedCleared,
      });
      const parentDoc = db
        .collection("corporations")
        .docs.find((d) => String(d._id) === String(parent._id));
      if (expectedCleared) expect(parentDoc).not.toHaveProperty("pendingDivestiture");
      else expect(parentDoc).toMatchObject({ pendingDivestiture: order });
      const sectors = db.collection("corporateSectors").docs;
      if (mode === "abandon") {
        expect(sectors.find((s) => String(s._id) === String(childSite._id))).toBeUndefined();
      } else if (mode === "list_for_sale") {
        expect(sectors.find((s) => String(s._id) === String(childSite._id))).toMatchObject({
          corporationId: childSite.corporationId,
          forSale: expect.objectContaining({ priceAnchor: expect.any(Number) }),
        });
      } else {
        if (!result.ok || !result.spunOffCorporationId) throw new Error("Missing spin-off ID");
        expect(sectors.find((s) => String(s._id) === String(childSite._id))).toMatchObject({
          corporationId: new ObjectId(result.spunOffCorporationId),
        });
      }
    }
  );

  it("picks the smallest eligible site across the whole controlled group", async () => {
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
    const parentSite = sector(parent._id, 30);
    const childSmallSite = sector(child._id, 10);
    const childLargeSite = sector(child._id, 10);
    const db = createInMemoryDb();
    db.seed("corporations", [{ ...parent }, { ...child }, { ...rival }]);
    db.seed("corporateSectors", [
      parentSite,
      childSmallSite,
      childLargeSite,
      sector(rival._id, 50),
    ]);
    db.seed("gameState", [{ _id: "current", currentTurn: 714 }]);

    const result = await complyWithAntitrustOrder(
      db as unknown as Db,
      parent,
      userId,
      null,
      "abandon",
      714,
      new Date()
    );
    expect(result).toMatchObject({ ok: true, affectedCount: 1, cleared: true });
    const sectors = db.collection("corporateSectors").docs;
    expect(sectors.find((s) => String(s._id) === String(parentSite._id))).toBeDefined();
    expect(sectors.find((s) => String(s._id) === String(childSmallSite._id))).toBeUndefined();
    expect(sectors.find((s) => String(s._id) === String(childLargeSite._id))).toBeDefined();
    expect(
      db.collection("corporations").docs.find((d) => String(d._id) === String(parent._id))
    ).not.toHaveProperty("pendingDivestiture");
  });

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

  it("gives same-state keyless spin-off sites distinct site keys so both can move", async () => {
    const userId = new ObjectId();
    const order = {
      reviewId: new ObjectId(),
      sectorType: "energy" as const,
      countryId: "JP",
      thresholdPercent: 50,
      dueTurn: 726,
    };
    const parent = makeCorporation({ userId, pendingDivestiture: order });
    const rival = makeCorporation();
    const site = (corporationId: ObjectId, revenue: number) => ({
      _id: new ObjectId(),
      corporationId,
      countryId: "JP",
      stateId: "TOH",
      sectorType: "energy",
      revenue,
    });
    const db = createInMemoryDb();
    db.seed("corporations", [{ ...parent }, { ...rival }]);
    db.seed("corporateSectors", [
      site(parent._id, 100),
      site(parent._id, 300),
      site(rival._id, 100),
    ]);
    db.seed("gameState", [{ _id: "current", currentTurn: 714 }]);
    const nationalCorp = makeCorporation({
      countryId: "JP",
      countryOwnerId: "JP",
      isPrimaryNationalCorporation: true,
    });
    vi.mocked(pickOrCreateNppCeoForNewCorp).mockResolvedValueOnce(new ObjectId());
    await db.collection("corporations").insertOne({ ...nationalCorp });

    const result = await complyWithAntitrustOrder(
      db as unknown as Db,
      parent,
      userId,
      null,
      "spin_off_local_gov",
      714,
      new Date()
    );
    expect(result).toMatchObject({ ok: true, affectedCount: 2, cleared: true });
    if (!result.ok || !result.spunOffCorporationId) throw new Error("Missing spin-off ID");
    const newId = new ObjectId(result.spunOffCorporationId);
    const moved = db
      .collection("corporateSectors")
      .docs.filter((s) => String(s.corporationId) === String(newId));
    expect(moved).toHaveLength(2);
    const keys = moved.map((s) => String(s.nationalizationSiteKey ?? ""));
    expect(keys.every((key) => key.length > 0)).toBe(true);
    expect(new Set(keys).size).toBe(2);
  });

  it("still clears an order when the group's measured share is already below the threshold", async () => {
    const { db, parent, run } = setup(49);
    expect(await run("abandon")).toMatchObject({ ok: true, affectedCount: 0, cleared: true });
    expect(
      db.collection("corporations").docs.find((d) => String(d._id) === String(parent._id))
    ).not.toHaveProperty("pendingDivestiture");
  });
});
