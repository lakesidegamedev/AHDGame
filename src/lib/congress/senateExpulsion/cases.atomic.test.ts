import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { fileSenateExpulsion, castSenateExpulsionVote, tallySenateExpulsion } from "./cases";

function fixture() {
  const f = createTransactionalMemoryDb();
  const filer = new ObjectId(),
    target = new ObjectId(),
    seat = new ObjectId();
  f.memory.seed("electedOfficials", [
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "senate",
      characterId: filer,
      state: "CA",
      senateClass: 1,
      electedAt: new Date("2026-01-01"),
      seatsHeld: 1,
    },
    {
      _id: seat,
      countryId: "US",
      officeType: "senate",
      characterId: target,
      state: "NY",
      senateClass: 2,
      electedAt: new Date("2026-01-01"),
      seatsHeld: 1,
    },
  ]);
  return {
    ...f,
    filer,
    target,
    seat,
    expected: {
      targetKind: "character" as const,
      targetId: target,
      electedAt: new Date("2026-01-01"),
    },
  };
}

describe("transactional Senate expulsion", () => {
  it("serializes concurrent filings, retaining a normal conflict and one case", async () => {
    const f = fixture();
    const results = await Promise.allSettled([
      fileSenateExpulsion(f.db, f.filer, "Senator", f.seat, "A reason for review", 1, f.expected),
      fileSenateExpulsion(f.db, f.filer, "Senator", f.seat, "A different reason", 1, f.expected),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason.status).toBe(409);
    expect(await f.db.collection("senateExpulsions").countDocuments({ status: "voting" })).toBe(1);
  });
  it("retains old cases and rejects votes on a closed case even if a new one opens", async () => {
    const f = fixture();
    const first = await fileSenateExpulsion(
      f.db,
      f.filer,
      "Senator",
      f.seat,
      "A reason for review",
      1,
      f.expected
    );
    await f.db
      .collection("senateExpulsions")
      .updateOne({ _id: first._id }, { $set: { status: "failed" } });
    const second = await fileSenateExpulsion(
      f.db,
      f.filer,
      "Senator",
      f.seat,
      "A different reason",
      30,
      f.expected
    );
    expect(String(second._id)).not.toBe(String(first._id));
    await expect(castSenateExpulsionVote(f.db, first._id, f.filer, "aye", 30)).rejects.toThrow(
      /not open/
    );
    await castSenateExpulsionVote(f.db, second._id, f.filer, "aye", 30);
    expect(await f.db.collection("senateExpulsions").countDocuments({})).toBe(2);
    const stored = await f.db.collection("senateExpulsions").findOne({ _id: second._id });
    await f.db.collection("electedOfficials").deleteOne({ characterId: f.filer });
    const remaining = await f.db.collection("electedOfficials").find({}).toArray();
    expect(tallySenateExpulsion(remaining as never, stored!.votes).ayes).toBe(0);
  });
  it.each(["holder", "term"])("rejects a filing if the selected %s changed", async (change) => {
    const f = fixture();
    const update =
      change === "holder" ? { characterId: new ObjectId() } : { electedAt: new Date("2026-02-01") };
    await f.db.collection("electedOfficials").updateOne({ _id: f.seat }, { $set: update });
    await expect(
      fileSenateExpulsion(f.db, f.filer, "Senator", f.seat, "A reason for review", 1, f.expected)
    ).rejects.toThrow(/selected senator or term changed/);
    expect(await f.db.collection("senateExpulsions").countDocuments({})).toBe(0);
  });

  it("rejects zero-seat filers and voters", async () => {
    const f = fixture();
    await f.db
      .collection("electedOfficials")
      .updateOne({ characterId: f.filer }, { $set: { seatsHeld: 0 } });
    await expect(
      fileSenateExpulsion(f.db, f.filer, "Senator", f.seat, "A reason for review", 1, f.expected)
    ).rejects.toThrow(/sitting US senator/);
    await expect(castSenateExpulsionVote(f.db, new ObjectId(), f.filer, "aye", 1)).rejects.toThrow(
      /sitting US senator/
    );
  });
});
