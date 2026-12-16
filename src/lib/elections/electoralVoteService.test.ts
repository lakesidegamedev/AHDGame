import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { computeElectoralVotes } from "./electoralVoteService";

it("uses exactly the roster's electoral votes in the national tally fallback", async () => {
  const { db } = createTransactionalMemoryDb();
  const result = await computeElectoralVotes(
    db,
    {
      _id: new ObjectId(),
      electionId: new ObjectId(),
      state: "national",
      totalVotes: { a: 2_006, b: 2_006, c: 1_296, d: 2 },
      candidateNames: {},
      candidateParties: {},
      turnSnapshots: [],
      finalized: false,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
    new Map(),
    new Map(),
    [{ unitId: "fixture", stateId: "fixture", ev: 531, electorateShare: 1 }]
  );
  const votes = Object.values(result.electoralVotesByCandidate ?? {});
  expect(votes.reduce((total, count) => total + count, 0)).toBe(531);
  expect(votes.every((count) => Number.isInteger(count) && count >= 0)).toBe(true);
});
