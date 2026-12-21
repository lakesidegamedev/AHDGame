import { describe, expect, it, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { updatePoliticianPagesAfterElection } from "./updatePoliticianPageOnElection";

function cursorOf<T>(docs: T[]) {
  const c = {
    project: vi.fn(() => c),
    toArray: vi.fn().mockResolvedValue(docs),
  };
  return c;
}

describe("updatePoliticianPagesAfterElection", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
  });

  it("batches party lookups, override lookups, and bulkWrite across all candidates", async () => {
    const electionId = new ObjectId();
    const winCandId = new ObjectId();
    const loseCandId = new ObjectId();
    const nppCandId = new ObjectId();
    const winCharId = new ObjectId();
    const loseCharId = new ObjectId();
    const now = new Date("2026-06-01T00:00:00Z");

    const election = {
      _id: electionId,
      countryId: "US",
      electionType: "senate",
      state: "OH",
      status: "completed",
      endTime: now,
    } as unknown as Election;

    const candidates = [
      { _id: winCandId, characterId: winCharId, party: "1", isNPP: false },
      { _id: loseCandId, characterId: loseCharId, party: "2", isNPP: false },
      { _id: nppCandId, characterId: new ObjectId(), party: "1", isNPP: true },
    ] as unknown as ElectionCandidate[];

    const tally = {
      totalVotes: {
        [winCandId.toString()]: 600,
        [loseCandId.toString()]: 300,
        [nppCandId.toString()]: 100,
      },
    } as unknown as ElectionVoteTally;

    db.collection("electionCandidates").find.mockReturnValue(cursorOf(candidates) as never);
    db.collection("states").findOne.mockResolvedValue({ _id: "OH", name: "Ohio" });
    db.collection("politicalParties").find.mockReturnValue(
      cursorOf([
        { sequentialId: 1, name: "Democratic" },
        { sequentialId: 2, name: "Republican" },
      ]) as never
    );
    db.collection("politicianOverrides").find.mockReturnValue(
      cursorOf([
        {
          _id: new ObjectId(),
          politicianId: winCharId.toString(),
          electionHistory: [
            {
              electionId: "prior-race",
              electionType: "house",
              state: "OH",
              year: 2022,
              result: "won",
              party: "Democratic",
              officeLabel: "U.S. House (Ohio)",
              completedAt: new Date("2022-11-08T00:00:00Z"),
            },
          ],
          updatedAt: now,
        },
      ]) as never
    );

    await updatePoliticianPagesAfterElection(
      db as unknown as Db,
      election,
      [winCandId.toString(), loseCandId.toString(), nppCandId.toString()],
      tally,
      new Set([winCandId.toString()]),
      new Set([loseCandId.toString()]),
      {},
      now
    );

    expect(db.collection("politicalParties").find).toHaveBeenCalledTimes(1);
    expect(db.collection("politicalParties").findOne).not.toHaveBeenCalled();
    expect(db.collection("politicianOverrides").find).toHaveBeenCalledTimes(1);
    expect(db.collection("politicianOverrides").findOne).not.toHaveBeenCalled();
    expect(db.collection("politicianOverrides").updateOne).not.toHaveBeenCalled();
    expect(db.collection("politicianOverrides").insertOne).not.toHaveBeenCalled();
    expect(db.collection("politicianOverrides").bulkWrite).toHaveBeenCalledTimes(1);

    const ops = db.collection("politicianOverrides").bulkWrite.mock.calls[0]?.[0] ?? [];
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({
      updateOne: {
        filter: { politicianId: winCharId.toString() },
        update: {
          $set: {
            electionHistory: [
              expect.objectContaining({
                electionId: electionId.toString(),
                result: "won",
                votes: 600,
                votesPct: 60,
                party: "Democratic",
                stateName: "Ohio",
              }),
              expect.objectContaining({ electionId: "prior-race" }),
            ],
          },
        },
      },
    });
    expect(db.collection("politicianOverrides").bulkWrite.mock.calls[0][0][1]).toMatchObject({
      insertOne: {
        document: {
          politicianId: loseCharId.toString(),
          electionHistory: [
            expect.objectContaining({
              electionId: electionId.toString(),
              result: "lost",
              votes: 300,
              votesPct: 30,
              party: "Republican",
            }),
          ],
        },
      },
    });
  });

  it("skips incomplete elections before touching the database", async () => {
    await updatePoliticianPagesAfterElection(
      db as unknown as Db,
      { status: "active" } as unknown as Election,
      [],
      null,
      new Set(),
      new Set(),
      {},
      new Date()
    );
    expect(db.collection).not.toHaveBeenCalled();
  });
});
