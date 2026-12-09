import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  castSenateExpulsionVote,
  fileSenateExpulsion,
  resolveSenateExpulsion,
  tallySenateExpulsion,
  type SenateExpulsion,
} from "./cases";

vi.mock("@/lib/db/sessionDb", () => ({
  afterCommit: async () => {},
  unboundDb: (db: Db) => db,
  withSessionDb: (db: Db, fn: (tx: Db) => unknown) => fn(db),
}));
const senator = (id: ObjectId, overrides: Partial<ElectedOfficial> = {}): ElectedOfficial => ({
  _id: new ObjectId(),
  officeType: "senate",
  characterId: id,
  countryId: "US",
  state: "CA",
  senateClass: 1,
  electedAt: new Date("2026-01-01"),
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  ...overrides,
});

describe("Senate expulsion", () => {
  it("weights seated NPP blocs and ignores vacant or former voters", () => {
    const player = new ObjectId(),
      npp = new ObjectId(),
      departed = new ObjectId();
    const seats = [
      senator(player),
      senator(new ObjectId(), { characterId: null, isNPP: true, nppId: npp, seatsHeld: 3 }),
      senator(new ObjectId(), { characterId: null, nppId: null }),
    ];
    expect(
      tallySenateExpulsion(seats, {
        [player.toString()]: "nay",
        [`npp_${npp}`]: "aye",
        [departed.toString()]: "aye",
      })
    ).toEqual({ seats: 4, ayes: 3, nays: 1, needed: 3 });
  });
  it("allows a sitting senator to file for an individual incumbent and blocks an existing case", async () => {
    const db = createMockDb(),
      filer = new ObjectId(),
      target = senator(new ObjectId());
    db.collection("electedOfficials")
      .findOne.mockResolvedValueOnce(senator(filer))
      .mockResolvedValueOnce(target);
    db.collection("senateExpulsions").findOne.mockResolvedValueOnce(null);
    db.collection("electedOfficials").updateOne.mockResolvedValue({ matchedCount: 1 });
    await fileSenateExpulsion(
      db as unknown as Db,
      filer,
      "Senator",
      target._id,
      "Misconduct alleged",
      10,
      { targetKind: "character", targetId: target.characterId!, electedAt: target.electedAt! }
    );
    expect(db.collection("senateExpulsions").insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        targetId: target.characterId,
        seatId: target._id,
        status: "voting",
        endsOnTurn: 34,
      })
    );
    db.collection("electedOfficials")
      .findOne.mockResolvedValueOnce(senator(filer))
      .mockResolvedValueOnce(target);
    db.collection("senateExpulsions").findOne.mockResolvedValueOnce({ status: "voting" });
    await expect(
      fileSenateExpulsion(
        db as unknown as Db,
        filer,
        "Senator",
        target._id,
        "Misconduct alleged",
        10,
        { targetKind: "character", targetId: target.characterId!, electedAt: target.electedAt! }
      )
    ).rejects.toThrow(/already open/);
  });
  it("rejects multi-seat targets and votes by non-senators", async () => {
    const db = createMockDb(),
      filer = new ObjectId(),
      target = senator(new ObjectId(), { seatsHeld: 2 });
    db.collection("electedOfficials")
      .findOne.mockResolvedValueOnce(senator(filer))
      .mockResolvedValueOnce(target)
      .mockResolvedValueOnce(null);
    await expect(
      fileSenateExpulsion(
        db as unknown as Db,
        filer,
        "Senator",
        target._id,
        "Misconduct alleged",
        10,
        { targetKind: "character", targetId: target.characterId!, electedAt: target.electedAt! }
      )
    ).rejects.toThrow(/Multi-seat/);
    await expect(
      castSenateExpulsionVote(db as unknown as Db, target._id, filer, "aye", 10)
    ).rejects.toThrow(/sitting US senator/);
  });
  it("uses NPP ballots at closure and guards removal by seat and incumbent", async () => {
    const db = createMockDb(),
      person = new ObjectId(),
      target = senator(person, { party: "1" });
    const nppA = new ObjectId(),
      nppB = new ObjectId();
    const otherA = senator(new ObjectId(), {
      characterId: null,
      nppId: nppA,
      isNPP: true,
      party: "2",
    });
    const otherB = senator(new ObjectId(), {
      characterId: null,
      nppId: nppB,
      isNPP: true,
      party: "2",
    });
    const motion: SenateExpulsion = {
      _id: person,
      seatId: target._id,
      targetId: person,
      targetKind: "character",
      targetName: "Senator",
      targetParty: "1",
      state: "CA",
      senateClass: 1,
      electedAt: target.electedAt,
      reason: "Misconduct alleged",
      filedBy: new ObjectId(),
      filedByName: "Senator",
      openedTurn: 1,
      endsOnTurn: 25,
      status: "voting",
      votes: {},
    };
    db.collection("senateExpulsions").findOne.mockResolvedValue(motion);
    db.collection("electedOfficials").find().toArray.mockResolvedValue([target, otherA, otherB]);
    db.collection("electedOfficials").updateOne.mockResolvedValue({ matchedCount: 1 });
    db.collection("npps")
      .find()
      .toArray.mockResolvedValue([
        { _id: nppA, policies: { economic: 5, social: 5 } },
        { _id: nppB, policies: { economic: 5, social: 5 } },
      ]);
    db.collection("politicalParties")
      .find()
      .toArray.mockResolvedValue([
        { sequentialId: 1, tier: "major" },
        { sequentialId: 2, tier: "major" },
      ]);
    db.collection("characters").findOne.mockResolvedValue({
      policies: { economic: -5, social: -5 },
    });
    await resolveSenateExpulsion(db as unknown as Db, motion._id, 25, new Date());
    expect(db.collection("electedOfficials").updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: target._id,
        characterId: person,
        state: "CA",
        senateClass: 1,
        electedAt: target.electedAt,
      }),
      expect.any(Object)
    );
    expect(db.collection("senateExpulsions").updateOne).toHaveBeenCalledWith(
      { _id: person, status: "voting" },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "passed",
          votes: expect.objectContaining({ [`npp_${nppA}`]: "aye", [`npp_${nppB}`]: "aye" }),
        }),
      })
    );
  });

  it("marks a replaced incumbent stale without removing the new holder", async () => {
    const db = createMockDb(),
      old = new ObjectId(),
      target = senator(new ObjectId());
    const motion: SenateExpulsion = {
      _id: old,
      seatId: target._id,
      targetId: old,
      targetKind: "character",
      targetName: "Former",
      state: "CA",
      senateClass: 1,
      electedAt: target.electedAt,
      reason: "Misconduct alleged",
      filedBy: new ObjectId(),
      filedByName: "Senator",
      openedTurn: 1,
      endsOnTurn: 25,
      status: "voting",
      votes: {},
    };
    db.collection("senateExpulsions").findOne.mockResolvedValue(motion);
    db.collection("electedOfficials").find().toArray.mockResolvedValue([target]);
    await resolveSenateExpulsion(db as unknown as Db, motion._id, 25, new Date());
    expect(db.collection("senateExpulsions").updateOne).toHaveBeenCalledWith(
      { _id: old, status: "voting" },
      expect.objectContaining({ $set: expect.objectContaining({ status: "stale" }) })
    );
    expect(db.collection("electedOfficials").updateOne).not.toHaveBeenCalled();
  });
});
