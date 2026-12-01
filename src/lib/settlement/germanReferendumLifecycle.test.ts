import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { campaignPeacefulGermanReferendum } from "./germanReferendumCampaign";
import { closeGermanPeacefulReferendum } from "./closeGermanPeacefulReferendum";

function fixture() {
  const f = createTransactionalMemoryDb();
  const actorId = new ObjectId(),
    proposalId = new ObjectId().toHexString();
  f.memory.seed("gameState", [
    {
      _id: "current",
      worldEpochId: "world",
      currentTurn: 10,
      isProcessing: false,
      processingTargetTurn: null,
    },
  ]);
  f.memory.seed("characters", [
    { _id: actorId, countryId: "DE", actions: 3, currencyBalances: { campaign: 100000 } },
  ]);
  f.memory.seed("germanPeacefulReferendums", [
    { _id: "active", kind: "lock", proposalId },
    {
      _id: proposalId,
      kind: "proposal",
      status: "campaigning",
      worldEpochId: "world",
      approvals: {},
      window: {
        opensTurn: 10,
        closesTurn: 58,
        west: { cohorts: [{ groupId: "voters", share: 1, turnout: 60, yesLean: 50 }] },
        east: { cohorts: [{ groupId: "voters", share: 1, turnout: 60, yesLean: 50 }] },
      },
    },
  ]);
  return { ...f, actorId, proposalId };
}
describe("German peaceful referendum lifecycle", () => {
  it("atomically charges and applies a campaign card once across retries", async () => {
    const f = fixture();
    const action = {
      actorId: f.actorId,
      proposalId: f.proposalId,
      countryId: "DE" as const,
      side: "yes" as const,
      presetId: "press_conference",
      target: "whole" as const,
      requestId: "one",
    };
    const [a, b] = await Promise.all([
      campaignPeacefulGermanReferendum(f.db, action),
      campaignPeacefulGermanReferendum(f.db, action),
    ]);
    expect([a, b]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ok: true, replayed: false }),
        expect.objectContaining({ ok: true, replayed: true }),
      ])
    );
    expect(await f.db.collection("characters").findOne({ _id: f.actorId })).toMatchObject({
      actions: 2,
      currencyBalances: { campaign: 60000 },
    });
    const proposal = await f.db
      .collection("germanPeacefulReferendums")
      .findOne({ _id: f.proposalId });
    expect(proposal?.window.west.modifiers[0].leanMod).toBe(0.5);
    expect(proposal?.window.east.modifiers).toBeUndefined();
    expect((await campaignPeacefulGermanReferendum(f.db, { ...action, side: "no" })).ok).toBe(
      false
    );
  });
  it("does not charge a foreign voter or spend after the deadline", async () => {
    const f = fixture();
    const action = {
      actorId: f.actorId,
      proposalId: f.proposalId,
      countryId: "DD" as const,
      side: "yes" as const,
      presetId: "press_conference",
      target: "whole" as const,
      requestId: "one",
    };
    expect((await campaignPeacefulGermanReferendum(f.db, action)).ok).toBe(false);
    await f.db.collection("gameState").updateOne({ _id: "current" }, { $set: { currentTurn: 58 } });
    expect((await campaignPeacefulGermanReferendum(f.db, { ...action, countryId: "DE" })).ok).toBe(
      false
    );
    expect(await f.db.collection("characters").findOne({ _id: f.actorId })).toMatchObject({
      actions: 3,
    });
  });
  it("closes once at the shared deadline, preserving the result without a merger", async () => {
    const f = fixture();
    expect(await closeGermanPeacefulReferendum(f.db, 57)).toBe(false);
    expect(await closeGermanPeacefulReferendum(f.db, 58)).toBe(true);
    const proposal = await f.db
      .collection("germanPeacefulReferendums")
      .findOne({ _id: f.proposalId });
    expect(["rejected", "approved_pending_review"]).toContain(proposal?.status);
    expect(proposal?.result).toBeDefined();
    expect(await closeGermanPeacefulReferendum(f.db, 59)).toBe(false);
    const active = await f.db.collection("germanPeacefulReferendums").findOne({ _id: "active" });
    if (proposal?.status === "rejected") expect(active).toBeNull();
    else expect(active?.proposalId).toBe(f.proposalId);
  });
});
