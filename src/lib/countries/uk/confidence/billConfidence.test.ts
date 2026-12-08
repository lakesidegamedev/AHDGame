import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { Bill } from "@/lib/db/types/legislation";
import { designateConfidenceBill, resolveConfidenceBillDefeat } from "./billConfidence";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";

const vacate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/turn/parliamentaryGovernment", () => ({ unformGovernmentAndVacatePM: vacate }));

function fixture() {
  const f = createTransactionalMemoryDb();
  const pm = new ObjectId();
  const formedAt = new Date("2020-01-01T00:00:00Z");
  const bill = {
    _id: new ObjectId(),
    countryId: "UK",
    status: "active",
    currentChamber: "commons",
    votingEndsOnTurn: 12,
    title: "Bill",
  } as Bill;
  f.memory.seed("bills", [{ ...bill }]);
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 10, isProcessing: false }]);
  f.memory.seed("electedOfficials", [
    { _id: new ObjectId(), countryId: "UK", officeType: "commons", characterId: pm },
  ]);
  f.memory.seed("governmentFormations", [
    { _id: "UK", status: "formed", pmCharacterId: pm, formedAt, formedTurn: 2 },
  ]);
  return { ...f, pm, formedAt, bill };
}

describe("Commons confidence bills", () => {
  it("only lets the seated PM designate while a full turn remains", async () => {
    const f = fixture();
    expect(
      (await designateConfidenceBill(f.db, f.bill, new ObjectId(), 10, new Date())).status
    ).toBe(403);
    expect((await designateConfidenceBill(f.db, f.bill, f.pm, 12, new Date())).status).toBe(409);
    expect((await designateConfidenceBill(f.db, f.bill, f.pm, 10, new Date())).status).toBe(200);
    expect(f.memory.collection("bills").docs[0].confidenceDesignation).toMatchObject({
      pmCharacterId: f.pm,
      formedAt: f.formedAt,
    });
  });
  it("refuses an in-progress or resumable turn before designating", async () => {
    const f = fixture();
    await gameStateCollection(f.db).updateOne({ _id: "current" }, { $set: { isProcessing: true } });
    expect((await designateConfidenceBill(f.db, f.bill, f.pm, 10, new Date())).status).toBe(409);
    await gameStateCollection(f.db).updateOne(
      { _id: "current" },
      { $set: { isProcessing: false, processingTargetTurn: 11 } }
    );
    expect((await designateConfidenceBill(f.db, f.bill, f.pm, 10, new Date())).status).toBe(409);
    expect(f.memory.collection("bills").docs[0].confidenceDesignation).toBeUndefined();
  });
  it("refuses a nominal PM who no longer holds a Commons seat", async () => {
    const f = fixture();
    await f.db.collection("electedOfficials").deleteMany({ characterId: f.pm });
    expect((await designateConfidenceBill(f.db, f.bill, f.pm, 10, new Date())).status).toBe(403);
    expect(f.memory.collection("bills").docs[0].confidenceDesignation).toBeUndefined();
  });
  it("does not remove a later government even if the same PM returned", async () => {
    const f = fixture();
    await designateConfidenceBill(f.db, f.bill, f.pm, 10, new Date());
    await getGovernmentFormationsCollection(f.db).updateOne(
      { _id: "UK" },
      { $set: { formedAt: new Date("2021-01-01"), formedTurn: 20 } }
    );
    await resolveConfidenceBillDefeat(
      f.db,
      f.memory.collection("bills").docs[0] as unknown as Bill,
      new Date()
    );
    expect(vacate).not.toHaveBeenCalled();
  });
  it("vacates the pinned government on a Commons defeat", async () => {
    const f = fixture();
    await designateConfidenceBill(f.db, f.bill, f.pm, 10, new Date());
    await resolveConfidenceBillDefeat(
      f.db,
      f.memory.collection("bills").docs[0] as unknown as Bill,
      new Date()
    );
    expect(vacate).toHaveBeenCalledOnce();
  });
});
