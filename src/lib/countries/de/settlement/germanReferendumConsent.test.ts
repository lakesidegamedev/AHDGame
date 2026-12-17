import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { germanPeacefulReferendumsCollection } from "@/lib/db/repositories/germanPeacefulReferendums";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { consentGermanReferendum } from "./germanReferendumConsent";

vi.mock("./loadGermanElectorates", () => ({
  loadGermanElectorates: vi.fn(async (_db, turn: number) => ({
    opensTurn: turn,
    closesTurn: turn + 48,
    west: { cohorts: [] },
    east: { cohorts: [] },
  })),
}));
function fixture() {
  const f = createTransactionalMemoryDb();
  const west = new ObjectId(),
    east = new ObjectId();
  f.memory.seed("gameState", [
    {
      _id: "current",
      worldEpochId: "world",
      preset: "1979-default",
      currentTurn: 10,
      isProcessing: false,
      processingTargetTurn: null,
    },
  ]);
  f.memory.seed("countryGameStates", [
    { _id: "DE", status: "active" },
    { _id: "DD", status: "active" },
  ]);
  f.memory.seed("countryState", [
    { _id: "DE", governmentType: "parliamentaryRepublic" },
    { _id: "DD", governmentType: "onePartyState" },
  ]);
  f.memory.seed("governmentFormations", [
    {
      _id: "DE",
      status: "formed",
      cycle: 1,
      formedAt: new Date("2000-01-01"),
      pmCharacterId: west,
      pmNppId: null,
      governingPartyId: "1",
    },
    {
      _id: "DD",
      status: "formed",
      cycle: 1,
      formedAt: new Date("2000-01-01"),
      pmCharacterId: east,
      pmNppId: null,
      governingPartyId: "2",
    },
  ]);
  return { ...f, west, east };
}
describe("German peaceful referendum consent", () => {
  it("admits one active proposal when both governments try to open concurrently", async () => {
    const f = fixture();
    const results = await Promise.all([
      consentGermanReferendum(f.db, { countryId: "DE", actorId: f.west }),
      consentGermanReferendum(f.db, { countryId: "DD", actorId: f.east }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(
      await germanPeacefulReferendumsCollection(f.db).countDocuments({ kind: "proposal" })
    ).toBe(1);
  });
  it("allows the governing party chair to consent for an NPP-led government", async () => {
    const f = fixture();
    await governmentFormationsCollection(f.db).updateOne(
      { _id: "DD" },
      { $set: { pmCharacterId: null, pmNppId: new ObjectId() } }
    );
    f.memory.seed("politicalParties", [
      { _id: new ObjectId(), countryId: "DD", sequentialId: 2, chairId: f.east },
    ]);
    expect(await consentGermanReferendum(f.db, { countryId: "DD", actorId: f.east })).toMatchObject(
      { ok: true, proposal: { status: "consenting" } }
    );
  });
  it("requires both current governments before opening a single shared window", async () => {
    const f = fixture();
    const first = await consentGermanReferendum(f.db, { countryId: "DE", actorId: f.west });
    expect(first).toMatchObject({ ok: true, proposal: { status: "consenting" } });
    if (!first.ok) return;
    const second = await consentGermanReferendum(f.db, {
      countryId: "DD",
      actorId: f.east,
      proposalId: first.proposal._id,
    });
    expect(second).toMatchObject({
      ok: true,
      proposal: { status: "campaigning", window: { opensTurn: 10, closesTurn: 58 } },
    });
    expect(
      (await germanPeacefulReferendumsCollection(f.db).findOne({ _id: first.proposal._id }))
        ?.approvals
    ).toHaveProperty("DE");
  });
  it("invalidates an earlier approval when that government changes", async () => {
    const f = fixture();
    const first = await consentGermanReferendum(f.db, { countryId: "DE", actorId: f.west });
    if (!first.ok) throw new Error(first.error);
    const successor = new ObjectId();
    await governmentFormationsCollection(f.db).updateOne(
      { _id: "DE" },
      { $set: { cycle: 2, pmCharacterId: successor } }
    );
    const second = await consentGermanReferendum(f.db, {
      countryId: "DD",
      actorId: f.east,
      proposalId: first.proposal._id,
    });
    expect(second).toMatchObject({
      ok: true,
      proposal: { status: "consenting", approvals: { DD: {} } },
    });
    if (!second.ok) return;
    expect(second.proposal.approvals.DE).toBeUndefined();
    expect(
      await consentGermanReferendum(f.db, {
        countryId: "DE",
        actorId: successor,
        proposalId: first.proposal._id,
      })
    ).toMatchObject({ ok: true, proposal: { status: "campaigning" } });
  });
  it("refuses stale selections, strangers and a processing turn without persisting approval", async () => {
    const f = fixture();
    expect((await consentGermanReferendum(f.db, { countryId: "DE", actorId: f.east })).ok).toBe(
      false
    );
    const first = await consentGermanReferendum(f.db, { countryId: "DE", actorId: f.west });
    if (!first.ok) throw new Error(first.error);
    expect(
      (
        await consentGermanReferendum(f.db, {
          countryId: "DD",
          actorId: f.east,
          proposalId: "stale",
        })
      ).ok
    ).toBe(false);
    await gameStateCollection(f.db).updateOne({ _id: "current" }, { $set: { isProcessing: true } });
    expect(
      (
        await consentGermanReferendum(f.db, {
          countryId: "DD",
          actorId: f.east,
          proposalId: first.proposal._id,
        })
      ).ok
    ).toBe(false);
    expect(
      (await germanPeacefulReferendumsCollection(f.db).findOne({ _id: first.proposal._id }))?.status
    ).toBe("consenting");
  });
});
