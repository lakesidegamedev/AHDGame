import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withSessionDb } from "@/lib/db/sessionDb";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";
import { applyInterimChairAppointmentEffect } from "./proposals";

vi.mock("@/lib/coalitions/syncCoalitionChair", () => ({ syncCoalitionChairsForParty: vi.fn() }));

function fixture(vice = false) {
  const f = createTransactionalMemoryDb();
  const partyId = new ObjectId(),
    candidate = new ObjectId(),
    vacancyId = new ObjectId(),
    electionId = new ObjectId(),
    userId = new ObjectId();
  f.memory.seed("politicalParties", [
    {
      _id: partyId,
      sequentialId: 7,
      countryId: "US",
      chairId: null,
      viceChairId: vice ? candidate : null,
      treasurerId: null,
      committeeIds: [candidate],
      interimChairVacancy: { removalId: vacancyId, openedAtTurn: 10 },
      interimChair: null,
    },
  ]);
  f.memory.seed("characters", [{ _id: candidate, party: "7", countryId: "US", userId }]);
  f.memory.seed("nationalPartyElections", [
    {
      _id: electionId,
      partyId: "7",
      countryId: "US",
      position: "chair",
      status: "voting",
      endTurn: 100,
    },
  ]);
  const proposal = {
    _id: new ObjectId(),
    partyId,
    countryId: "US",
    type: "interimChairAppointment",
    interimChairAppointment: { targetCharacterId: candidate, vacancyId, electionId },
  } as CommitteeProposal;
  return { ...f, partyId, candidate, electionId, proposal, userId };
}

describe("interim chair appointment", () => {
  it.each([false, true])(
    "installs one eligible committee choice (vice chair: %s)",
    async (vice) => {
      const f = fixture(vice);
      expect(
        await withSessionDb(f.db, (db) => applyInterimChairAppointmentEffect(db, f.proposal, 20))
      ).toBe(true);
      const party = await f.db.collection("politicalParties").findOne({ _id: f.partyId });
      expect(party?.interimChair.characterId).toEqual(f.candidate);
      expect(party?.chairId).toEqual(vice ? null : f.candidate);
      expect(party?.viceChairId).toEqual(vice ? f.candidate : null);
    }
  );
  it("allows one appointment when the same vacancy is resolved twice", async () => {
    const f = fixture();
    const results = await Promise.all([
      withSessionDb(f.db, (db) => applyInterimChairAppointmentEffect(db, f.proposal, 20)),
      withSessionDb(f.db, (db) => applyInterimChairAppointmentEffect(db, f.proposal, 20)),
    ]);
    expect(results.sort()).toEqual([false, true]);
  });
  it("rejects a nominee whose account is banned", async () => {
    const f = fixture();
    f.memory.seed("users", [{ _id: f.userId, isBanned: true }]);
    expect(
      await withSessionDb(f.db, (db) => applyInterimChairAppointmentEffect(db, f.proposal, 20))
    ).toBe(false);
  });
  it("rejects a stale vacancy, a departed nominee, and a closed election", async () => {
    for (const change of ["vacancy", "nominee", "election"] as const) {
      const f = fixture();
      if (change === "vacancy")
        await f.db
          .collection("politicalParties")
          .updateOne(
            { _id: f.partyId },
            { $set: { "interimChairVacancy.removalId": new ObjectId() } }
          );
      if (change === "nominee")
        await f.db
          .collection("characters")
          .updateOne({ _id: f.candidate }, { $set: { party: "independent" } });
      if (change === "election")
        await f.db
          .collection("nationalPartyElections")
          .updateOne({ _id: f.electionId }, { $set: { status: "completed" } });
      expect(
        await withSessionDb(f.db, (db) => applyInterimChairAppointmentEffect(db, f.proposal, 20))
      ).toBe(false);
      expect(
        (await f.db.collection("politicalParties").findOne({ _id: f.partyId }))?.chairId
      ).toBeNull();
    }
  });
});
