import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import type { CountryId } from "@/lib/constants/countries";
import { shardForRegion } from "@/lib/maps/regionManifest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadNationalVoteByRegion } from "./nationalVoteByRegion";

const candidates = [
  { id: "a", economicPosition: -2, socialPosition: -1 },
  { id: "b", economicPosition: 2, socialPosition: 1 },
];
const votes = { a: 6_000_001, b: 5_500_000 };

function world(states: Record<string, unknown>[]) {
  const memory = createInMemoryDb();
  memory.seed("states", states);
  return memory as unknown as Db;
}
const load = (db: Db, countryId: string) =>
  loadNationalVoteByRegion(db, {
    countryId: countryId as CountryId,
    preset: "2027-default",
    startingYear: 2027,
    votes,
    candidates,
  });

describe("regional view of a national presidential vote", () => {
  it.each(["FR", "UKR", "TR", "RU", "IR", "KR", "MX", "TW", "BR", "NG"])(
    "shows %s's real regions, on a map, when the world merges the country",
    async (countryId) => {
      const db = world([{ _id: `${countryId}_ALL`, countryId, name: countryId, population: 1 }]);
      const out = await load(db, countryId);
      expect(out.length).toBeGreaterThan(2);
      for (const id of ["a", "b"] as const)
        expect(out.reduce((n, r) => n + r.votesByCandidate[id], 0)).toBe(votes[id]);
      expect(out.filter((r) => !shardForRegion(r.id)).map((r) => r.id)).toEqual([]);
      const shares = out.map(
        (r) => r.votesByCandidate.a / (r.votesByCandidate.a + r.votesByCandidate.b)
      );
      expect(Math.max(...shares) - Math.min(...shares)).toBeGreaterThan(0.005);
      console.log(countryId, shares.map((s) => s.toFixed(3)).join(" "));
    }
  );

  it("uses the live regions of a world that keeps them", async () => {
    const db = world([
      { _id: "FR_IDF", countryId: "FR", name: "Paris Region", population: 12 },
      { _id: "FR_OUE", countryId: "FR", name: "West", population: 8 },
    ]);
    expect((await load(db, "FR")).map((r) => r.name).sort()).toEqual(["Paris Region", "West"]);
  });

  it("stays empty until ballots are counted", async () => {
    const out = await loadNationalVoteByRegion(world([]), {
      countryId: "FR" as CountryId,
      preset: "2027-default",
      startingYear: 2027,
      votes: {},
      candidates,
    });
    expect(out).toEqual([]);
  });
});
