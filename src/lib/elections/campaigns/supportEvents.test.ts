import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { transitionPlayerEndorsement } from "./supportEvents";

describe("player endorsement Support", () => {
  it("reverses each row's exact grant on replacement or withdrawal", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const electionId = new ObjectId();
    const characterId = new ObjectId();
    const target = {
      _id: new ObjectId(),
      characterId: new ObjectId(),
      characterName: "Endorsee",
      status: "active",
      support: 99,
    };
    const otherRace = { ...target, _id: new ObjectId(), support: 65 };
    const full = { ...target, _id: new ObjectId(), support: 100 };
    const next = { ...target, _id: new ObjectId(), characterId: new ObjectId(), support: 50 };
    memory.seed("electionCandidates", [target, otherRace, full, next]);
    const transition = (candidate?: typeof target) =>
      withSessionDb(db, (db) =>
        transitionPlayerEndorsement(db, {
          characterId,
          characterName: "Endorser",
          electionId,
          candidate,
          now: new Date(),
        })
      );
    const support = () => memory.collection("electionCandidates").docs.map((row) => row.support);

    const landed = await transition(target);
    expect(landed.endorsement?.supportDeltas).toEqual([
      { candidateId: target._id, delta: 1 },
      { candidateId: otherRace._id, delta: 3 },
    ]);
    expect(support()).toEqual([100, 68, 100, 50]);
    expect((await transition(target)).endorsement?._id).toEqual(landed.endorsement?._id);
    expect(support()).toEqual([100, 68, 100, 50]);

    await transition(next);
    expect(support()).toEqual([99, 65, 100, 53]);
    await transition();
    await transition();
    expect(support()).toEqual([99, 65, 100, 50]);
  });
});
