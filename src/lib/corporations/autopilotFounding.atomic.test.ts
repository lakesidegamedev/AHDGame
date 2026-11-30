import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { Corporation } from "@/lib/db/types/corporation";
import { commitSiteCashMutation } from "./siteCashMutation";

function fixture(cash = 100) {
  const f = createTransactionalMemoryDb(),
    ceoId = new ObjectId(),
    userId = new ObjectId(),
    id = new ObjectId().toHexString();
  const proposal = {
    id,
    kind: "found",
    issuedTurn: 10,
    ceoId: ceoId.toString(),
    userId: userId.toString(),
    stateId: "NY",
    countryId: "US",
    sectorType: "energy",
    maxCostLocal: 50,
  };
  const corporation = {
    _id: new ObjectId(),
    ceoId,
    userId,
    ceoType: "character",
    countryId: "US",
    liquidCapital: cash,
    autopilot: { enabledTurn: 1, proposals: { found: proposal } },
    operatorPolicy: { setTurn: 1, actions: { found: "ask" } },
  } as unknown as Corporation;
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 10, isProcessing: false }]);
  f.memory.seed("corporations", [{ ...corporation }]);
  f.memory.seed("corporateSectors", []);
  return { ...f, corporation, id };
}
const now = new Date("2026-01-03T00:00:00Z");

describe("autopilot founding approval", () => {
  it("couples the proposal, cash and one site under duplicate approval", async () => {
    const { db, memory, corporation, id } = fixture();
    const execute = () =>
      commitSiteCashMutation(db, {
        corporation,
        chargeLocal: 50,
        site: { insert: { _id: new ObjectId(), corporationId: corporation._id } },
        now,
        autopilotFoundProposalId: id,
      });
    const results = await Promise.all([execute(), execute()]);
    expect(results.sort()).toEqual([false, true]);
    expect(
      (await memory.collection("corporations").findOne({ _id: corporation._id }))?.liquidCapital
    ).toBe(50);
    expect(memory.collection("corporateSectors").docs).toHaveLength(1);
  });
  it("rejects insufficient cash, changed CEO and an uncompleted proposal turn", async () => {
    for (const kind of ["cash", "ceo", "turn", "recovery"] as const) {
      const { db, memory, corporation, id } = fixture(kind === "cash" ? 20 : 100);
      if (kind === "ceo")
        await memory
          .collection("corporations")
          .updateOne({ _id: corporation._id }, { $set: { ceoId: new ObjectId() } });
      if (kind === "turn")
        await memory
          .collection("gameState")
          .updateOne({ _id: "current" }, { $set: { currentTurn: 9 } });
      if (kind === "recovery")
        await memory
          .collection("gameState")
          .updateOne({ _id: "current" }, { $set: { processingTargetTurn: 11 } });
      expect(
        await commitSiteCashMutation(db, {
          corporation,
          chargeLocal: 50,
          site: { insert: { _id: new ObjectId(), corporationId: corporation._id } },
          now,
          autopilotFoundProposalId: id,
        })
      ).toBe(false);
      expect(memory.collection("corporateSectors").docs).toHaveLength(0);
    }
  });
});
