import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { Corporation } from "@/lib/db/types/corporation";
import { approveAutopilotDividend } from "./approveAutopilotDividend";

function fixture() {
  const f = createTransactionalMemoryDb(),
    ceoId = new ObjectId(),
    userId = new ObjectId();
  const proposal = {
    id: new ObjectId().toHexString(),
    kind: "dividends",
    issuedTurn: 10,
    ceoId: ceoId.toString(),
    userId: userId.toString(),
    fromRate: 5,
    lastChangeMs: null,
    rate: 10,
  };
  const corporation = {
    _id: new ObjectId(),
    ceoId,
    userId,
    ceoType: "character",
    countryId: "US",
    dividendRate: 5,
    autopilot: { enabledTurn: 1, proposals: { dividends: proposal } },
    operatorPolicy: { setTurn: 1, actions: { dividends: "ask" } },
  } as unknown as Corporation;
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 10, isProcessing: false }]);
  f.memory.seed("corporations", [{ ...corporation }]);
  f.memory.seed("corporationPrivatizationVotes", []);
  return { ...f, corporation, proposal };
}
const now = new Date("2026-01-03T00:00:00Z"),
  cooldown = 24 * 60 * 60 * 1000;

describe("autopilot dividend approval", () => {
  it("consumes and applies exactly once under concurrent approval", async () => {
    const { db, memory, corporation, proposal } = fixture();
    const results = await Promise.all([
      approveAutopilotDividend(db, corporation, proposal.id, 10, now, cooldown),
      approveAutopilotDividend(db, corporation, proposal.id, 10, now, cooldown),
    ]);
    expect(results.sort()).toEqual([false, true]);
    const row = await memory.collection("corporations").findOne({ _id: corporation._id });
    expect(row?.dividendRate).toBe(10);
    expect(
      (row?.autopilot as { proposals: Record<string, unknown> }).proposals.dividends
    ).toBeUndefined();
  });
  it("rejects a changed CEO, changed rate, active turn, or bailout", async () => {
    for (const change of [
      { ceoId: new ObjectId() },
      { dividendRate: 7 },
      { imfBailoutActive: true },
    ]) {
      const { db, memory, corporation, proposal } = fixture();
      await memory.collection("corporations").updateOne({ _id: corporation._id }, { $set: change });
      expect(await approveAutopilotDividend(db, corporation, proposal.id, 10, now, cooldown)).toBe(
        false
      );
    }
    const { db, memory, corporation, proposal } = fixture();
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { isProcessing: false, processingTargetTurn: 11 } });
    expect(await approveAutopilotDividend(db, corporation, proposal.id, 10, now, cooldown)).toBe(
      false
    );
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { isProcessing: true, processingTargetTurn: null } });
    expect(await approveAutopilotDividend(db, corporation, proposal.id, 10, now, cooldown)).toBe(
      false
    );
  });
});
