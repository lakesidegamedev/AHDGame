import { expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { loadGermanElectorates } from "./loadGermanElectorates";

vi.mock("@/lib/demographics/bucketProfile", () => ({
  getBucketProfileForRegion: vi.fn(() => [
    { dim: "age", buckets: [{ id: "voters", sharePct: 100, turnout: 60 }] },
  ]),
}));

it("snapshots both countries using their voting-eligible populations", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("states", [
    { _id: "W2", countryId: "DE", population: 100, votingEligiblePopulation: 20 },
    { _id: "W1", countryId: "DE", population: 100, votingEligiblePopulation: 80 },
    { _id: "E1", countryId: "DD", population: 500 },
  ]);
  memory.seed("stateDemographics", [
    { _id: "W1", countryId: "DE" },
    { _id: "W2", countryId: "DE" },
    { _id: "E1", countryId: "DD" },
  ]);
  const window = await loadGermanElectorates(db, 3, "1979-default");
  expect(window.west.cohorts.map((cohort) => cohort.share)).toEqual([0.8, 0.2]);
  expect(window.east.cohorts).toHaveLength(1);
});

it("refuses an electorate with a missing or foreign demographics row", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("states", [
    { _id: "W1", countryId: "DE", population: 100 },
    { _id: "E1", countryId: "DD", population: 100 },
  ]);
  memory.seed("stateDemographics", [
    { _id: "W1", countryId: "DE" },
    { _id: "E1", countryId: "DE" },
  ]);
  await expect(loadGermanElectorates(db, 3, "1979-default")).rejects.toThrow(/demographics/);
});
