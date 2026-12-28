import { ObjectId, type Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { HealContext } from "../types";
import { defect } from "./AHD-direct-president-runoffs";

const NOW = new Date("2027-01-02T00:00:00Z");
const ctx: HealContext = { env: "prod", dryRun: false, now: NOW };

function world(
  countryId: string,
  votes: number[],
  extra: { holderNppId?: ObjectId; busy?: number } = {}
) {
  const memory = createInMemoryDb();
  const electionId = new ObjectId();
  const people = votes.map(() => new ObjectId());
  const rows = votes.map((_, i) => ({
    _id: new ObjectId(),
    electionId,
    isNPP: true,
    nppId: people[i],
    characterId: null,
    party: String(i),
    status: "withdrawn",
    withdrawnAt: NOW,
  }));
  memory.seed("gameState", [{ _id: "current", currentTurn: 15 }]);
  memory.seed("elections", [
    { _id: electionId, countryId, electionType: "president", status: "resolved", createdAt: NOW },
  ]);
  memory.seed("electionVoteTallies", [
    {
      _id: new ObjectId(),
      electionId,
      finalized: true,
      totalVotes: Object.fromEntries(rows.map((r, i) => [String(r._id), votes[i]])),
    },
  ]);
  memory.seed("electionCandidates", [
    ...rows,
    ...(extra.busy === undefined
      ? []
      : [
          {
            ...rows[extra.busy]!,
            _id: new ObjectId(),
            electionId: new ObjectId(),
            status: "active",
          },
        ]),
  ]);
  memory.seed("electedOfficials", [
    {
      _id: new ObjectId(),
      countryId,
      officeType: "president",
      characterId: null,
      nppId: extra.holderNppId ?? null,
    },
  ]);
  return { db: memory as unknown as InMemoryDb & Db, electionId, rows, people };
}

describe("direct presidential races closed without a result", () => {
  it("hands a race with votes back to the resolver with its certified finalists", async () => {
    const { db, electionId, rows } = world("FR", [40, 35, 25]);
    const plan = await defect.plan(db, ctx);
    expect(plan.affected).toBe(1);
    await defect.apply(db, plan, ctx);

    const election = await db.collection("elections").findOne({ _id: electionId });
    const tally = await db.collection("electionVoteTallies").findOne({ electionId });
    expect(election).toMatchObject({ status: "completed", resolving: false });
    expect(tally).toMatchObject({
      finalized: false,
      directPresidentialResult: {
        outcome: "runoff",
        finalistIds: [String(rows[0]!._id), String(rows[1]!._id)],
      },
    });
    expect(await defect.verify(db, ctx)).toMatchObject({ ok: true, remaining: 0 });
    expect((await defect.plan(db, ctx)).affected).toBe(0);
  });

  it("holds a race again when no ballot was ever counted", async () => {
    const { db, electionId } = world("TR", [0, 0, 0]);
    await defect.apply(db, await defect.plan(db, ctx), ctx);
    expect(await db.collection("elections").findOne({ _id: electionId })).toMatchObject({
      status: "active",
      startTurn: 15,
      endTurn: 27,
    });
    expect(await db.collection("electionCandidates").countDocuments({ status: "active" })).toBe(3);
  });

  it("still repairs a race when someone who never stood was given the office", async () => {
    const { db } = world("UKR", [40, 35, 25], { holderNppId: new ObjectId() });
    expect((await defect.plan(db, ctx)).affected).toBe(1);
  });

  it("reports a finalist who has since entered another race instead of breaking it", async () => {
    const { db } = world("IR", [40, 35, 25], { busy: 1 });
    expect((await defect.detect(db, ctx)).affected).toBe(1);
    expect((await defect.plan(db, ctx)).affected).toBe(0);
  });

  it("ignores a race whose winner holds the office", async () => {
    const { db, people } = world("FR", [60, 40]);
    await db
      .collection("electedOfficials")
      .updateOne({ countryId: "FR" }, { $set: { nppId: people[0] } });
    expect((await defect.detect(db, ctx)).affected).toBe(0);
  });
});
