import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { fileArticlesOfImpeachment } from "./fileArticles";
import { tallyImpeachmentChamber, passesSenateConviction } from "./impeachmentTally";
import { processImpeachmentLifecycle } from "@/lib/turn/impeachmentLifecycle";

vi.mock("@/lib/gameState", () => ({
  getGameState: async () => ({ currentTurn: 100 }),
  getGameStateCore: async () => ({ currentTurn: 100 }),
}));
vi.mock("@/lib/impeachment/autoVoteNpps", () => ({
  autoVoteNppsForImpeachmentStage: async (
    _db: unknown,
    imp: { senateVotes: object; houseVotes: object; stage: string }
  ) => (imp.stage === "house" ? imp.houseVotes : imp.senateVotes),
}));

/**
 * A governor's state-legislature trial whose window closes on the same turn a
 * state senate election re-seats the chamber. The ballots were cast by the
 * chamber that opened the trial; the verdict must follow those weights, not
 * the incoming chamber's.
 */
function fixture() {
  const f = createTransactionalMemoryDb();
  const filer = new ObjectId(),
    governor = new ObjectId(),
    blocA = new ObjectId(),
    blocB = new ObjectId(),
    blocC = new ObjectId();
  f.memory.seed("characters", [
    { _id: filer, name: "State Senator", countryId: "US" },
    { _id: governor, name: "Governor", countryId: "US" },
  ]);
  f.memory.seed("electedOfficials", [
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "governor",
      state: "TX",
      characterId: governor,
    },
    // Chamber that sat when the trial opened: 31 seats.
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "stateSenate",
      state: "TX",
      characterId: filer,
      seatsHeld: 11,
    },
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "stateSenate",
      state: "TX",
      isNPP: true,
      nppId: blocA,
      seatsHeld: 9,
    },
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "stateSenate",
      state: "TX",
      isNPP: true,
      nppId: blocB,
      seatsHeld: 11,
    },
  ]);
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 100 }]);
  return {
    ...f,
    filer,
    filerDoc: { _id: filer, name: "State Senator", countryId: "US" as const, party: "1" },
    governor,
    blocA,
    blocB,
    blocC,
  };
}

/** Re-seat the TX state senate: the voter loses the seat and the bloc weights move. */
async function reseatChamber(w: ReturnType<typeof fixture>) {
  await w.db.collection("electedOfficials").deleteMany({ officeType: "stateSenate", state: "TX" });
  await w.db.collection("electedOfficials").insertMany([
    {
      countryId: "US",
      officeType: "stateSenate",
      state: "TX",
      isNPP: true,
      nppId: w.blocA,
      seatsHeld: 15,
    },
    {
      countryId: "US",
      officeType: "stateSenate",
      state: "TX",
      isNPP: true,
      nppId: w.blocB,
      seatsHeld: 9,
    },
    {
      countryId: "US",
      officeType: "stateSenate",
      state: "TX",
      isNPP: true,
      nppId: w.blocC,
      seatsHeld: 7,
    },
  ] as never);
}

describe("impeachment trial chamber snapshot", () => {
  it("freezes the chamber roster and seats when the stage's voting opens", async () => {
    const w = fixture();
    const { impeachmentId } = await fileArticlesOfImpeachment(w.db, "US", w.filerDoc, true, {
      office: "governor",
      state: "TX",
    });
    const doc = await w.db.collection("impeachments").findOne({ _id: new ObjectId(impeachmentId) });
    expect(doc?.senateChamber).toEqual({
      seats: 31,
      weights: {
        [w.filer.toString()]: 11,
        [`npp_${w.blocA.toString()}`]: 9,
        [`npp_${w.blocB.toString()}`]: 11,
      },
    });
  });

  it("convicts on the frozen chamber's seats even after a same-turn election re-seats it", async () => {
    const w = fixture();
    const { impeachmentId } = await fileArticlesOfImpeachment(w.db, "US", w.filerDoc, true, {
      office: "governor",
      state: "TX",
    });
    const id = new ObjectId(impeachmentId);
    const votes = {
      [w.filer.toString()]: "aye",
      [`npp_${w.blocA.toString()}`]: "nay",
      [`npp_${w.blocB.toString()}`]: "aye",
    } as const;
    await w.db
      .collection("impeachments")
      .updateOne({ _id: id }, { $set: { senateVotingEndsOnTurn: 100, senateVotes: votes } });

    // The same-turn election lands before the lifecycle tally runs.
    await reseatChamber(w);

    // Live-roster tally (the reported defect) drops the departed voter and
    // re-weights the survivors, acquitting 22-9 ayes.
    const liveTally = await tallyImpeachmentChamber(w.db, "US", "stateSenate", votes, "TX");
    expect(liveTally).toEqual({ for: 9, against: 15, seats: 31 });
    expect(passesSenateConviction(liveTally)).toBe(false);

    const frozen = await w.db.collection("impeachments").findOne({ _id: id });
    expect(await processImpeachmentLifecycle(w.db, 100, new Date())).toEqual({ resolved: 1 });
    expect(await w.db.collection("impeachments").findOne({ _id: id })).toMatchObject({
      stage: "convicted",
    });
    expect(frozen?.senateChamber?.seats).toBe(31);
    expect(
      await w.db.collection("electedOfficials").findOne({ officeType: "governor", state: "TX" })
    ).toMatchObject({ characterId: null });
  });

  it("still acquits a legacy case (no snapshot) whose chamber was re-seated before the tally", async () => {
    const w = fixture();
    const { impeachmentId } = await fileArticlesOfImpeachment(w.db, "US", w.filerDoc, true, {
      office: "governor",
      state: "TX",
    });
    const id = new ObjectId(impeachmentId);
    await w.db.collection("impeachments").updateOne(
      { _id: id },
      {
        $set: {
          senateVotingEndsOnTurn: 100,
          senateVotes: {
            [w.filer.toString()]: "aye",
            [`npp_${w.blocA.toString()}`]: "nay",
            [`npp_${w.blocB.toString()}`]: "aye",
          },
        },
        $unset: { senateChamber: "" },
      }
    );
    await reseatChamber(w);
    expect(await processImpeachmentLifecycle(w.db, 100, new Date())).toEqual({ resolved: 1 });
    expect(await w.db.collection("impeachments").findOne({ _id: id })).toMatchObject({
      stage: "acquitted",
    });
  });
});
