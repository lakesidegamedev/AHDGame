import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { expelNppBetweenTerms } from "./expel";

function world() {
  const w = createTransactionalMemoryDb();
  const recordId = new ObjectId();
  const chairId = new ObjectId();
  const nppId = new ObjectId();
  const countryId = "US";
  const partyId = "1";
  w.memory.seed("gameState", [{ _id: "current", currentTurn: 20 }]);
  w.memory.seed("politicalParties", [{ _id: recordId, countryId, sequentialId: 1, chairId }]);
  w.memory.seed("npps", [
    { _id: nppId, name: "Patel", countryId, party: partyId, retiredAt: null },
  ]);
  const args = {
    countryId,
    partyId,
    chair: { _id: chairId, countryId, party: partyId },
    nppId,
    now: new Date(),
  } as const;
  return { ...w, recordId, nppId, args };
}

describe("expelNppBetweenTerms", () => {
  it("sets the politician unaffiliated and clears caucus and pending slate membership", async () => {
    const w = world();
    w.memory.seed("slateCandidates", [
      { candidateType: "npp", candidateId: w.nppId, status: "invited" },
    ]);
    w.memory.seed("caucusMemberships", [
      { memberType: "npp", memberId: w.nppId, status: "active" },
    ]);
    expect(await withAtomicResult(w.db, (db) => expelNppBetweenTerms(db, w.args))).toMatchObject({
      ok: true,
    });
    expect(w.memory.collection("npps").docs[0]).toMatchObject({
      party: "",
      expelledFromParties: [w.recordId.toString()],
      lastPartySwitchTurn: 20,
    });
    expect(w.memory.collection("slateCandidates").docs[0].status).toBe("withdrawn");
    expect(w.memory.collection("caucusMemberships").docs[0].status).toBe("left");
  });

  it("protects active candidates and requires the chair", async () => {
    const w = world();
    const electionId = new ObjectId();
    w.memory.seed("elections", [{ _id: electionId, status: "active" }]);
    w.memory.seed("electionCandidates", [{ electionId, nppId: w.nppId, status: "active" }]);
    expect(await withAtomicResult(w.db, (db) => expelNppBetweenTerms(db, w.args))).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(
      await withAtomicResult(w.db, (db) =>
        expelNppBetweenTerms(db, {
          ...w.args,
          chair: { ...w.args.chair, _id: new ObjectId() },
        })
      )
    ).toMatchObject({ ok: false, status: 403 });
    expect(w.memory.collection("npps").docs[0].party).toBe("1");
  });
});
