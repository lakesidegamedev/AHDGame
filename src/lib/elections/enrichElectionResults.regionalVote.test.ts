import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import type { CountryId } from "@/lib/constants/countries";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { makeCandidate, makeElection, makeNPP, makeParty } from "@/lib/test-utils/factories";
import { getGameTime } from "@/lib/time/gameTime";
import { resolveElection } from "./resolveElection";

vi.mock("@/lib/time/gameTime", () => ({ getGameTime: vi.fn() }));

/** A direct presidential race as the race page loads it, in a world of merged countries. */
async function racePage(countryId: string, round: 1 | 2) {
  vi.mocked(getGameTime).mockResolvedValue({
    currentTurn: 25,
    effectiveNow: new Date("2027-01-01T00:00:00Z"),
  } as never);
  const election = makeElection({
    countryId: countryId as CountryId,
    electionType: "president",
    state: countryId,
    status: "active",
    startTurn: 1,
    primaryEndTurn: 20,
    endTurn: 26,
    ...(round === 2 ? { specialPresidentRound: 2 as const } : {}),
  });
  const npps = [-3, 3].map((economic, i) =>
    makeNPP({ name: `Finalist ${i}`, party: String(i + 1), policies: { economic, social: 0 } })
  );
  const candidates = npps.map((npp) =>
    makeCandidate({
      electionId: election._id,
      characterId: new ObjectId(),
      characterName: npp.name,
      party: npp.party,
      status: "active",
      isNPP: true,
      nppId: npp._id,
    })
  );
  const memory = createInMemoryDb();
  const seed = (name: string, docs: object[]) =>
    memory.seed(name, docs as Parameters<typeof memory.seed>[1]);
  seed("elections", [election]);
  seed("npps", npps);
  seed("electionCandidates", candidates);
  seed("politicalParties", [makeParty({ sequentialId: 1 }), makeParty({ sequentialId: 2 })]);
  seed("states", [{ _id: `${countryId}_ALL`, countryId, name: countryId, population: 1_000_000 }]);
  seed("gameState", [
    { _id: "current", preset: "2027-default", startingYear: 2027, currentYear: 2027 },
  ]);
  const ids = candidates.map((c) => String(c._id));
  seed("electionVoteTallies", [
    {
      _id: new ObjectId(),
      electionId: election._id,
      state: countryId,
      totalVotes: { [ids[0]]: 5_300_000, [ids[1]]: 4_700_001 },
      candidateNames: {},
      candidateParties: { [ids[0]]: "1", [ids[1]]: "2" },
      turnSnapshots: [],
      finalized: false,
    },
  ]);
  const page = await resolveElection(memory as unknown as Db, election, {
    view: "full",
    userId: null,
  });
  return { regions: page?.generalVotes?.regionalVotes ?? [], ids, page };
}

describe("regional results on the race page", () => {
  it.each([
    ["FR", 1],
    ["FR", 2],
    ["UKR", 2],
    ["RU", 2],
    ["TR", 2],
    ["IR", 2],
  ] as const)("reach %s's presidential race in round %i", async (countryId, round) => {
    const { regions, ids } = await racePage(countryId, round);
    expect(regions.length).toBeGreaterThan(2);
    expect(regions.reduce((n, r) => n + r.votesByCandidate[ids[1]], 0)).toBe(4_700_001);
  });
});

describe("resolved two-round presidential first round", () => {
  it("links to the runoff it opened instead of waiting for a result", async () => {
    vi.mocked(getGameTime).mockResolvedValue({
      currentTurn: 27,
      effectiveNow: new Date("2027-01-02T00:00:00Z"),
    } as never);
    const election = makeElection({
      countryId: "RU" as CountryId,
      electionType: "president",
      state: "RU",
      status: "resolved",
      startTurn: 1,
      primaryEndTurn: 1,
      endTurn: 13,
    });
    const runoff = makeElection({
      countryId: "RU" as CountryId,
      electionType: "president",
      state: "RU",
      status: "resolved",
      specialPresidentRound: 2 as const,
      specialPresidentPredecessorId: election._id,
      startTurn: 20,
      primaryEndTurn: 20,
      endTurn: 26,
    });
    const npps = [-3, 3].map((economic, i) =>
      makeNPP({ name: `Finalist ${i}`, party: String(i + 1), policies: { economic, social: 0 } })
    );
    const candidates = npps.map((npp) =>
      makeCandidate({
        electionId: election._id,
        characterId: new ObjectId(),
        characterName: npp.name,
        party: npp.party,
        status: "withdrawn",
        isNPP: true,
        nppId: npp._id,
      })
    );
    const memory = createInMemoryDb();
    const seed = (name: string, docs: object[]) =>
      memory.seed(name, docs as Parameters<typeof memory.seed>[1]);
    seed("elections", [election, runoff]);
    seed("npps", npps);
    seed("electionCandidates", candidates);
    seed("politicalParties", [makeParty({ sequentialId: 1 }), makeParty({ sequentialId: 2 })]);
    seed("states", [{ _id: "RU_ALL", countryId: "RU", name: "RU", population: 1_000_000 }]);
    seed("gameState", [
      { _id: "current", preset: "2027-default", startingYear: 2027, currentYear: 2027 },
    ]);
    const ids = candidates.map((c) => String(c._id));
    seed("electionVoteTallies", [
      {
        _id: new ObjectId(),
        electionId: election._id,
        state: "RU",
        totalVotes: { [ids[0]]: 10_900_000, [ids[1]]: 4_900_000 },
        candidateNames: {},
        candidateParties: { [ids[0]]: "1", [ids[1]]: "2" },
        turnSnapshots: [],
        finalized: true,
        directPresidentialResult: { outcome: "runoff", finalistIds: [ids[0], ids[1]] },
      },
    ]);
    const page = await resolveElection(memory as unknown as Db, election, {
      view: "full",
      userId: null,
    });
    expect(page).not.toBeNull();
    expect(page?.russianPresidentialBallot).toBe(false);
    expect(page?.presidentialRunoffElectionId).toBe(String(runoff._id));
    expect(page?.generalVotes?.presidentialRunoffDecided).toBe(true);
  });
});
