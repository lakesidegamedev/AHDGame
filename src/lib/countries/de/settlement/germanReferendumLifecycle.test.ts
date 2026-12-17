import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { germanPeacefulReferendumsCollection } from "@/lib/db/repositories/germanPeacefulReferendums";
import { settlementCrisesCollection } from "@/lib/db/repositories/settlementCrises";
import type { GermanPeacefulReferendum } from "./germanReferendumConsent";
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
  f.memory.seed("countryGameStates", [
    { _id: "DE", status: "active" },
    { _id: "DD", status: "active" },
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
    const proposal = await germanPeacefulReferendumsCollection(
      f.db
    ).findOne<GermanPeacefulReferendum>({
      _id: f.proposalId,
    });
    expect(proposal?.window?.west.modifiers?.[0].leanMod).toBe(0.5);
    expect(proposal?.window?.east.modifiers).toBeUndefined();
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
    await gameStateCollection(f.db).updateOne({ _id: "current" }, { $set: { currentTurn: 58 } });
    expect((await campaignPeacefulGermanReferendum(f.db, { ...action, countryId: "DE" })).ok).toBe(
      false
    );
    expect(await f.db.collection("characters").findOne({ _id: f.actorId })).toMatchObject({
      actions: 3,
    });
  });
  it("queues the shared settlement once after both votes pass", async () => {
    const f = fixture();
    const referendums = germanPeacefulReferendumsCollection(f.db);
    const ballot = { cohorts: [{ groupId: "voters", share: 1, turnout: 60, yesLean: 99 }] };
    await referendums.updateOne(
      { _id: f.proposalId },
      { $set: { "window.west": ballot, "window.east": ballot } }
    );
    expect(await closeGermanPeacefulReferendum(f.db, 57)).toBe(false);
    expect(await closeGermanPeacefulReferendum(f.db, 58)).toBe(true);
    const proposal = await referendums.findOne<GermanPeacefulReferendum>({ _id: f.proposalId });
    expect(proposal?.status).toBe("approved_pending_reunification");
    expect(proposal?.result?.passed).toBe(true);
    const crises = settlementCrisesCollection(f.db);
    expect(await crises.findOne({ _id: proposal?.settlementId })).toMatchObject({
      status: "resolved",
      targetEntityId: "DE",
      challengerEntityId: "DD",
      peacefulReferendumId: f.proposalId,
    });
    expect(await closeGermanPeacefulReferendum(f.db, 59)).toBe(false);
    expect(await crises.countDocuments({})).toBe(1);
    await crises.updateOne(
      { _id: proposal?.settlementId },
      { $set: { actuationCompletedTurn: 59 } }
    );
    expect(await closeGermanPeacefulReferendum(f.db, 60)).toBe(true);
    expect(await referendums.findOne({ _id: f.proposalId })).toMatchObject({ status: "reunified" });
    expect(await referendums.findOne({ _id: "active" })).toBeNull();
  });

  it("requires approval in both electorates before queuing reunification", async () => {
    const f = fixture();
    const referendums = germanPeacefulReferendumsCollection(f.db);
    const west = { cohorts: [{ groupId: "voters", share: 1, turnout: 60, yesLean: 99 }] };
    const east = { cohorts: [{ groupId: "voters", share: 1, turnout: 60, yesLean: 1 }] };
    await referendums.updateOne(
      { _id: f.proposalId },
      { $set: { "window.west": west, "window.east": east } }
    );
    expect(await closeGermanPeacefulReferendum(f.db, 58)).toBe(true);
    expect(await referendums.findOne({ _id: f.proposalId })).toMatchObject({ status: "rejected" });
    expect(await settlementCrisesCollection(f.db).countDocuments({})).toBe(0);
    expect(await referendums.findOne({ _id: "active" })).toBeNull();
  });
});
