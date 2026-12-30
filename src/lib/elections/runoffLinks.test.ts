import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CountryId } from "@/lib/constants/countries";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { makeCandidate, makeElection, makeNPP, makeParty } from "@/lib/test-utils/factories";
import { getGameTime } from "@/lib/time/gameTime";
import { resolveElection } from "./resolveElection";

vi.mock("@/lib/time/gameTime", () => ({ getGameTime: vi.fn() }));

/** A resolved two-round presidential race: first round plus its runoff. */
async function seededRace() {
  const first = makeElection({
    countryId: "RU" as CountryId,
    electionType: "president",
    state: "RU",
    cycle: 0,
    seatId: "RU-president",
    status: "resolved",
    startTurn: 1,
    endTurn: 13,
  });
  const runoff = makeElection({
    countryId: "RU" as CountryId,
    electionType: "president",
    state: "RU",
    cycle: 0,
    seatId: "RU-president",
    status: "resolved",
    startTurn: 20,
    endTurn: 26,
    specialPresidentRound: 2,
    specialPresidentPredecessorId: first._id,
  });
  const npps = [0, 1].map((i) =>
    makeNPP({
      name: `Finalist ${i}`,
      party: String(i + 1),
      countryId: "RU",
      policies: { economic: i === 0 ? -3 : 3, social: 0 },
    })
  );
  const candidates = [first, runoff].flatMap((election) =>
    npps.map((npp) =>
      makeCandidate({
        electionId: election._id,
        characterId: new ObjectId(),
        characterName: npp.name,
        party: npp.party,
        status: "active",
        isNPP: true,
        nppId: npp._id,
      })
    )
  );
  const memory = createInMemoryDb();
  const seed = (name: string, docs: object[]) =>
    memory.seed(name, docs as Parameters<typeof memory.seed>[1]);
  seed("elections", [first, runoff]);
  seed("npps", npps);
  seed("electionCandidates", candidates);
  seed("politicalParties", [
    makeParty({ sequentialId: 1, countryId: "RU" }),
    makeParty({ sequentialId: 2, countryId: "RU" }),
  ]);
  seed("states", [{ _id: "RU_ALL", countryId: "RU", name: "Russia", population: 1_000_000 }]);
  seed("gameState", [
    { _id: "current", preset: "2027-default", startingYear: 2027, currentYear: 2027 },
  ]);
  for (const election of [first, runoff]) {
    seed("electionVoteTallies", []);
    memory.seed("electionVoteTallies", [
      {
        _id: new ObjectId(),
        electionId: election._id,
        state: "RU",
        totalVotes: {},
        candidateNames: {},
        candidateParties: {},
        turnSnapshots: [],
        finalized: true,
      },
    ]);
  }
  return { db: memory as unknown as Db, first, runoff };
}

describe("two-round presidential navigation", () => {
  beforeEach(() => {
    vi.mocked(getGameTime).mockResolvedValue({
      currentTurn: 30,
      effectiveNow: new Date("2027-01-01T00:00:00Z"),
    } as never);
  });

  it("links a resolved first round to its runoff", async () => {
    const { db, first, runoff } = await seededRace();
    const page = await resolveElection(db, first._id.toString(), { view: "full", userId: null });
    expect(page?.presidentialRunoffId).toBe(runoff._id.toString());
    expect(page?.presidentialFirstRoundId).toBeUndefined();
    expect(page?.nextElectionId).toBe(runoff._id.toString());
  });

  it("links a runoff back to its first round", async () => {
    const { db, first, runoff } = await seededRace();
    const page = await resolveElection(db, runoff._id.toString(), {
      view: "full",
      userId: null,
    });
    expect(page?.presidentialFirstRoundId).toBe(first._id.toString());
    expect(page?.presidentialRunoffId).toBeUndefined();
    expect(page?.isRunoff).toBe(true);
    expect(page?.prevElectionId).toBe(first._id.toString());
  });
});
