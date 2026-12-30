import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { NationalGoals } from "@/lib/db/types/nationalGoals";
import { advanceNationalGoals, loadNationalGoals } from "./nationalGoals";

async function world(): Promise<Db> {
  const db = createInMemoryDb() as unknown as Db;
  const ids = ["US", "UK", "DE"];
  await db.collection("countryState").insertMany(ids.map((id) => ({ _id: id as never })));
  await db.collection("governmentApprovals").insertMany(
    ids.map((id) => ({
      _id: id as never,
      countryId: id,
      approvalRating: 45,
      approvalRawRating: 45,
    }))
  );
  await db.collection("federalBudget").insertMany(
    ids.map((countryId) => ({
      countryId,
      gdp: 1e12,
      debtToGdpRatio: 0.5,
      economicFactors: { inflationRate: 2, gdpGrowth: 2 },
    }))
  );
  await db.collection("macroMetrics").insertMany(
    ids.map((id) => ({
      _id: getNationalDocId(id as never) as never,
      economic: { unemploymentRate: { value: 12 } },
    }))
  );
  return db;
}
const goalsOf = async (db: Db) =>
  (await db.collection("countryState").findOne({ _id: "US" as never }))?.nationalGoals as
    NationalGoals | undefined;
const approvalOf = async (db: Db) =>
  (await db.collection("governmentApprovals").findOne({ _id: "US" as never }))?.approvalRating;

describe("advanceNationalGoals", () => {
  it("sets goals once, pays for a reached one once, then renews the set", async () => {
    const db = await world();
    expect(await advanceNationalGoals(db, 1)).toEqual({ set: 3, met: 0 });
    const first = await goalsOf(db);
    expect(first?.goals.map((g) => g.kind)).toContain("jobs");
    expect(first?.rival?.countryId).not.toBe(first?.partner?.countryId);
    expect(await advanceNationalGoals(db, 2)).toEqual({ set: 0, met: 0 });

    await db
      .collection("macroMetrics")
      .updateOne(
        { _id: getNationalDocId("US") as never },
        { $set: { "economic.unemploymentRate.value": 6 } }
      );
    expect((await advanceNationalGoals(db, 3)).met).toBe(1);
    const paid = await approvalOf(db);
    expect(paid).toBeGreaterThan(45);
    const jobs = (await goalsOf(db))?.goals.find((g) => g.kind === "jobs");
    expect(jobs?.metTurn).toBe(3);
    expect((await advanceNationalGoals(db, 4)).met).toBe(0);
    expect(await approvalOf(db)).toBe(paid);

    const shown = await loadNationalGoals(db, "US");
    expect(shown?.values[shown.goals.goals.findIndex((g) => g.kind === "jobs")]).toBe(6);

    expect((await advanceNationalGoals(db, 97)).set).toBe(3);
    expect((await goalsOf(db))?.setTurn).toBe(97);
  });
});
