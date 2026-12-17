import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { pinAcquisitionBondManifest } from "./bondManifest";
import { withSessionDb } from "@/lib/db/sessionDb";

function fixture() {
  const f = createTransactionalMemoryDb();
  const offerId = new ObjectId(),
    targetId = new ObjectId(),
    buyerId = new ObjectId(),
    otherId = new ObjectId();
  const quote = {
    offerId,
    targetId,
    buyerId,
    priceAnchor: 9000,
    priceInAcquirerCapital: 8000,
    acquirerCurrency: "USD",
    targetCurrency: "GBP",
    worldEpochId: "epoch",
  };
  f.memory.seed("gameState", [{ _id: "current", worldEpochId: "epoch", currentTurn: 9 }]);
  f.memory.seed("acquisitionSettlements", [
    {
      _id: offerId,
      status: "in_progress",
      targetCorporationId: targetId,
      acquirerCorporationId: buyerId,
      priceAnchor: 9000,
      priceInAcquirerCapital: 8000,
      acquirerCurrency: "USD",
      targetCurrency: "GBP",
      legs: [{ applied: false }],
    },
  ]);
  f.memory.seed("acquisitionOffers", [
    {
      _id: offerId,
      targetCorporationId: targetId,
      acquirerCorporationId: buyerId,
      priceAnchor: 9000,
    },
  ]);
  f.memory.seed("corporations", [
    { _id: targetId, acquisitionSettlementId: offerId, countryId: "UK", liquidCurrencyCode: "GBP" },
  ]);
  const bondId = new ObjectId();
  f.memory.seed("bonds", [
    {
      _id: bondId,
      corporationId: targetId,
      totalIssued: 5000,
      publicFloat: 1,
      unsoldUnits: 0,
      holders: [
        { corporationId: buyerId, units: 2 },
        { characterId: otherId, units: 2, avgCostPerUnit: 300 },
      ],
      currencyCode: "GBP",
      couponRate: 7,
      maturityTurn: 30,
      issuedAtTurn: 10,
      maturityTurns: 20,
    },
  ]);
  return { ...f, quote, bondId };
}

describe("acquisition bond manifest", () => {
  it("pins complete bond terms and buyer-only retirement, and recovers the original after live drift", async () => {
    const f = fixture();
    const first = await pinAcquisitionBondManifest(f.db, f.quote);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.replayed).toBe(false);
    expect(first.manifest.bonds[0]).toMatchObject({
      buyerUnitsRetired: 2,
      faceRetired: 2000,
      remainingTotalIssued: 3000,
      cashToBuyer: 0,
      original: { couponRate: 7, currencyCode: "GBP", maturityTurn: 30 },
      remainingHolders: [{ units: 2, avgCostPerUnit: 300 }],
    });
    await f.db.collection("bonds").updateOne({ _id: f.bondId }, { $set: { couponRate: 50 } });
    const retry = await pinAcquisitionBondManifest(f.db, f.quote);
    expect(retry).toMatchObject({
      ok: true,
      replayed: true,
      manifest: { bonds: [{ original: { couponRate: 7 } }] },
    });
  });
  it("serializes concurrent capture and preserves one manifest", async () => {
    const f = fixture();
    const results = await Promise.all([
      pinAcquisitionBondManifest(f.db, f.quote),
      pinAcquisitionBondManifest(f.db, f.quote),
    ]);
    expect(results.map((result) => result.ok && result.replayed).sort()).toEqual([false, true]);
  });
  it("rolls back a captured manifest if the enclosing transaction fails", async () => {
    const f = fixture();
    await expect(
      withSessionDb(f.db, async (tx) => {
        expect((await pinAcquisitionBondManifest(tx, f.quote)).ok).toBe(true);
        throw new Error("abort");
      })
    ).rejects.toThrow("abort");
    expect(
      (await f.db.collection("acquisitionSettlements").findOne({ _id: f.quote.offerId }))
        ?.bondManifest
    ).toBeUndefined();
    expect(await pinAcquisitionBondManifest(f.db, f.quote)).toMatchObject({
      ok: true,
      replayed: false,
    });
  });
  it("refuses a different quote or world even after capture", async () => {
    const f = fixture();
    expect((await pinAcquisitionBondManifest(f.db, f.quote)).ok).toBe(true);
    expect((await pinAcquisitionBondManifest(f.db, { ...f.quote, priceAnchor: 1 })).ok).toBe(false);
    expect((await pinAcquisitionBondManifest(f.db, { ...f.quote, worldEpochId: "other" })).ok).toBe(
      false
    );
  });
  it("refuses unsafe capture after money moves, or while underwriting is pending", async () => {
    const f = fixture();
    await f.db
      .collection("acquisitionSettlements")
      .updateOne({ _id: f.quote.offerId }, { $set: { legs: [{ applied: true }] } });
    expect((await pinAcquisitionBondManifest(f.db, f.quote)).ok).toBe(false);
    await f.db
      .collection("acquisitionSettlements")
      .updateOne({ _id: f.quote.offerId }, { $set: { legs: [{ applied: false }] } });
    await f.db
      .collection("bonds")
      .updateOne(
        { _id: f.bondId },
        { $set: { unsoldUnits: 2, primaryUnderwriting: { bankId: new ObjectId() } } }
      );
    expect((await pinAcquisitionBondManifest(f.db, f.quote)).ok).toBe(false);
    expect(
      (await f.db.collection("acquisitionSettlements").findOne({ _id: f.quote.offerId }))
        ?.bondManifest
    ).toBeUndefined();
  });
});
