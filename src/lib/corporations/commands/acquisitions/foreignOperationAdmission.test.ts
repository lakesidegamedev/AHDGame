import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { foreignOperationsRestrictionId } from "@/lib/corporations/foreignOperations/store";
import { marketEntryMessage } from "@/lib/corporations/rules/marketEntry";
import {
  foreignMergerSitesMatch,
  prepareForeignMergerAdmission,
} from "./foreignOperationAdmission";

function world() {
  const f = createTransactionalMemoryDb();
  const offerId = new ObjectId(),
    acquirerId = new ObjectId(),
    targetId = new ObjectId(),
    siteId = new ObjectId();
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 10, isProcessing: false }]);
  f.memory.seed("corporations", [
    { _id: acquirerId, totalShares: 100, shareholders: [] },
    { _id: targetId },
  ]);
  f.memory.seed("corporateSectors", [
    { _id: siteId, corporationId: targetId, stateId: "CA", countryId: "UK", sectorType: "energy" },
  ]);
  f.memory.seed("states", [{ _id: "CA", countryId: "US" }]);
  f.memory.seed("acquisitionOffers", [
    {
      _id: offerId,
      status: "accepted",
      acquirerCorporationId: acquirerId,
      targetCorporationId: targetId,
    },
  ]);
  return { ...f, input: { offerId, acquirerId, targetId }, siteId };
}
function restriction(acquirerId: ObjectId) {
  return {
    _id: foreignOperationsRestrictionId("US", "energy", acquirerId),
    hostCountryId: "US",
    corporationId: acquirerId,
    sectorType: "energy",
    createdBy: new ObjectId(),
    createdTurn: 1,
  };
}

describe("prepared merger admission", () => {
  it("pins the current host and replays its admission after policy changes", async () => {
    const f = world();
    const first = await prepareForeignMergerAdmission(f.db, f.input);
    expect(first).toMatchObject({
      ok: true,
      replayed: false,
      admission: {
        sites: [{ siteId: f.siteId, stateId: "CA", countryId: "US", sectorType: "energy" }],
      },
    });
    f.memory.seed("foreignOperationsRestrictions", [restriction(f.input.acquirerId)]);
    const replay = await prepareForeignMergerAdmission(f.db, f.input);
    expect(replay).toEqual({ ...first, replayed: true });
  });
  it("serializes concurrent claims into one admission and one replay", async () => {
    const f = world();
    const results = await Promise.all([
      prepareForeignMergerAdmission(f.db, f.input),
      prepareForeignMergerAdmission(f.db, f.input),
    ]);
    expect(results.filter((result) => result.ok && !result.replayed)).toHaveLength(1);
    expect(results.filter((result) => result.ok && result.replayed)).toHaveLength(1);
  });

  it("rejects added, removed or structurally changed sites before payouts", async () => {
    const f = world();
    const result = await prepareForeignMergerAdmission(f.db, f.input);
    if (!result.ok) throw new Error(result.error);
    const sites = result.admission.sites;
    expect(foreignMergerSitesMatch(result.admission, [...sites])).toBe(true);
    expect(foreignMergerSitesMatch(result.admission, [])).toBe(false);
    expect(
      foreignMergerSitesMatch(result.admission, [...sites, { ...sites[0], siteId: new ObjectId() }])
    ).toBe(false);
    expect(foreignMergerSitesMatch(result.admission, [{ ...sites[0], countryId: "UK" }])).toBe(
      false
    );
  });

  it("atomically rolls back the target claim when the admission write fails", async () => {
    const f = world();
    const fault = withInjectedCrash(f.memory, {
      collection: "acquisitionOffers",
      op: "updateOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(prepareForeignMergerAdmission(fault.db, f.input)).rejects.toThrow();
    expect(
      (await f.db.collection("corporations").findOne({ _id: f.input.targetId }))
        ?.acquisitionSettlementId
    ).toBeUndefined();
    expect(
      (await f.db.collection("acquisitionOffers").findOne({ _id: f.input.offerId }))
        ?.foreignOperationAdmission
    ).toBeUndefined();
  });
  it("pins once when two retries race", async () => {
    const f = world();
    const attempts = await Promise.all([
      prepareForeignMergerAdmission(f.db, f.input),
      prepareForeignMergerAdmission(f.db, f.input),
    ]);
    expect(attempts.filter((attempt) => attempt.ok && !attempt.replayed)).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.ok && attempt.replayed)).toHaveLength(1);
  });

  it("refuses restricted sites before recording a claim", async () => {
    const f = world();
    f.memory.seed("foreignOperationsRestrictions", [restriction(f.input.acquirerId)]);
    expect(await prepareForeignMergerAdmission(f.db, f.input)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(
      await f.db.collection("corporations").findOne({ _id: f.input.targetId })
    ).not.toHaveProperty("acquisitionSettlementId");
    expect(
      await f.db.collection("acquisitionOffers").findOne({ _id: f.input.offerId })
    ).not.toHaveProperty("foreignOperationAdmission");
  });
  it("refuses while a previous turn remains resumable", async () => {
    const f = world();
    await f.db
      .collection("gameState")
      .updateOne({ _id: "current" as never }, { $set: { processingTargetTurn: 11 } });
    expect(await prepareForeignMergerAdmission(f.db, f.input)).toMatchObject({
      ok: false,
      status: 409,
    });
  });

  it("refuses acquisitions targeting a background country before recording a claim", async () => {
    const f = world();
    f.memory.seed("countryGameStates", [{ _id: "US", backgroundCountry: true }]);
    expect(await prepareForeignMergerAdmission(f.db, f.input)).toEqual({
      ok: false,
      status: 403,
      error: marketEntryMessage("background_country"),
    });
    expect(
      await f.db.collection("corporations").findOne({ _id: f.input.targetId })
    ).not.toHaveProperty("acquisitionSettlementId");
    expect(
      await f.db.collection("acquisitionOffers").findOne({ _id: f.input.offerId })
    ).not.toHaveProperty("foreignOperationAdmission");
  });
});
