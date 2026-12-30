/**
 * Unit tests for resolveOneGeneralElection — the core function that determines
 * election winners, writes elected officials, sends notifications, and spawns the
 * next election cycle.
 *
 * Each test mounts a minimal MockDb wired to the function under test. All
 * external side-effect modules are mocked so the database interaction can be
 * asserted precisely.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { resolveOneGeneralElection } from "./generalResolution";
import type { Db } from "mongodb";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { NPPContext } from "@/lib/turn/npp/context";
import { createNotifications } from "@/lib/notifications";
import { processElectionEntry } from "@/lib/turn/npp/electionEntry";
import { resolveOneGeneralElection as resolveBulgarianElection } from "./generalResolution";
import { resolveDirectNationalPresidentElection } from "./directNationalPresidentResolution";
import { JP_SHUGIIN_1994_CONSTITUENCIES } from "@/lib/countries/jp/data/jpShugiinConstituencies1994";
import { accumulateJapanBallots } from "@/lib/countries/jp/rules/shugiinBallotMath";

// ── Module mocks ─────────────────────────────────────────────────────────────

vi.mock("@/lib/notifications", () => ({
  createNotifications: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/wiki/updatePoliticianPageOnElection", () => ({
  updatePoliticianPagesAfterElection: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/congress/leadershipElections", () => ({
  triggerLeadershipElectionsAfterChamberVote: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/elections/resolution/presidentResolution", () => ({
  resolvePresidentElection: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/elections/resolution/directNationalPresidentResolution", () => ({
  resolveDirectNationalPresidentElection: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/elections/resolution/electionSpawning", () => ({
  spawnHouseElection: vi.fn().mockResolvedValue(undefined),
  spawnCommonsElection: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/turn/partyOrg/presence", () => ({
  updatePartyPresence: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/achievements", () => ({
  awardAchievement: vi.fn(),
  resolveUserIdFromCharacter: vi.fn().mockResolvedValue(new ObjectId()),
}));
vi.mock("@/lib/achievements/triggers", () => ({
  checkElectionWinAchievements: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/countries/ru/ruConvocation", () => ({
  handleRuConvocationReset: vi.fn().mockResolvedValue(undefined),
}));

// ── Helpers ──────────────────────────────────────────────────────────────────

const NOW = new Date("2025-11-15T00:00:00Z");
const CURRENT_TURN = 20;

function makeCursor(docs: unknown[]) {
  return {
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
}

function makeElection(overrides: Partial<Election> = {}): Election {
  return {
    _id: new ObjectId(),
    countryId: "US",
    electionType: "senate",
    state: "CA",
    cycle: 1,
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as Election;
}

function makeTally(
  electionId: ObjectId,
  totalVotes: Record<string, number>,
  overrides: Partial<ElectionVoteTally> = {}
): ElectionVoteTally {
  return {
    _id: new ObjectId(),
    electionId,
    state: "CA",
    totalVotes,
    candidateNames: {},
    candidateParties: {},
    turnSnapshots: [],
    finalized: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as ElectionVoteTally;
}

function makeCandidate(
  electionId: ObjectId,
  overrides: {
    isNPP?: boolean;
    nppId?: ObjectId;
    characterId?: ObjectId;
    party?: string;
    characterName?: string;
  } = {}
) {
  const id = new ObjectId();
  return {
    _id: id,
    electionId,
    characterId: overrides.isNPP ? undefined : (overrides.characterId ?? new ObjectId()),
    characterName: overrides.characterName ?? "Test Candidate",
    party: overrides.party ?? "DEM",
    status: "active",
    isNPP: overrides.isNPP ?? false,
    nppId: overrides.nppId,
    enteredAt: NOW,
  };
}

// ── Test setup ────────────────────────────────────────────────────────────────

let db: MockDb;

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();

  // Pre-init all collections touched by the function
  for (const name of [
    "elections",
    "electionVoteTallies",
    "electionCandidates",
    "electedOfficials",
    "characters",
    "npps",
    "campaigns",
    "statePartyOrg",
  ]) {
    db.collection(name);
  }

  // Default: no candidates found when querying by ID
  db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([]));
  db.collectionMocks["characters"]!.find.mockReturnValue(makeCursor([]));
  db.collectionMocks["npps"]!.find.mockReturnValue(makeCursor([]));
  db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue(null);
});

// ── resolveOneGeneralElection ─────────────────────────────────────────────────

describe("resolveOneGeneralElection", () => {
  it("routes a special presidential election outside the two-round countries to the direct national resolver", async () => {
    const election = makeElection({
      countryId: "CA",
      electionType: "special_president",
      state: "CA",
      totalSeats: 1,
    });
    const tally = makeTally(election._id, { [new ObjectId().toString()]: 500 });
    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );
    expect(resolveDirectNationalPresidentElection).toHaveBeenCalledWith(
      db,
      election,
      tally,
      NOW,
      CURRENT_TURN
    );
    expect(result.resolved).toBe(true);
  });

  it.each([false, true])(
    "certifies the Senate winner and leaves the seat vacant under a party policy (NPP: %s)",
    async (isNPP) => {
      const election = makeElection({ electionType: "senate", state: "TX", senateClass: 1 });
      const nppId = isNPP ? new ObjectId() : undefined;
      const winner = makeCandidate(election._id, { party: "1", isNPP, nppId });
      const candidateId = winner._id.toHexString();
      const tally = makeTally(election._id, { [candidateId]: 1000 });
      db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor([winner]));
      db.collectionMocks.characters!.find.mockReturnValue(
        makeCursor(isNPP ? [] : [{ _id: winner.characterId }])
      );
      db.collectionMocks.npps!.find.mockReturnValue(makeCursor(nppId ? [{ _id: nppId }] : []));
      const result = await resolveOneGeneralElection(
        db as unknown as Db,
        election,
        tally,
        CURRENT_TURN,
        NOW,
        null,
        undefined,
        undefined,
        undefined,
        new Set(["1"])
      );
      expect(result.resolved).toBe(true);
      expect(db.collectionMocks.electedOfficials!.insertOne).toHaveBeenCalledWith(
        expect.objectContaining({
          officeType: "senate",
          senateClass: 1,
          characterId: null,
          legislativeAbstention: { partyId: "1", candidateId, seats: 1 },
        })
      );
      const official = db.collectionMocks.electedOfficials!.insertOne.mock.calls[0][0];
      expect(official).not.toHaveProperty("party");
      expect(official).not.toHaveProperty("nppId");
      expect(db.collectionMocks.electionVoteTallies!.updateOne).toHaveBeenCalledWith(
        { electionId: election._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            finalized: true,
            seatsEstimate: { [candidateId]: 1 },
          }),
        })
      );
    }
  );

  it("persists the district receipt in the finalized House tally", async () => {
    const election = makeElection({ electionType: "house", state: "MT", totalSeats: 2 });
    const a = makeCandidate(election._id, { party: "1" }),
      b = makeCandidate(election._id, { party: "2" });
    const tally = makeTally(
      election._id,
      { [a._id.toString()]: 500, [b._id.toString()]: 500 },
      { state: "MT" }
    );
    db.collection("gameState");
    db.collection("states");
    db.collection("congressionalDistricts");
    db.collection("politicalParties");
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      preset: "2027-default",
      redistrictingEnabled: true,
      currentYear: 2027,
    });
    db.collectionMocks.states!.find.mockReturnValue(
      makeCursor([{ _id: "MT", countryId: "US", houseDistricts: 2 }])
    );
    db.collectionMocks.congressionalDistricts!.find.mockReturnValue(
      makeCursor(
        [1, 2].map((index) => ({
          _id: `US_MT_${index}`,
          countryId: "US",
          stateId: "MT",
          index,
          netLean: index === 1 ? -16 : 16,
        }))
      )
    );
    db.collectionMocks.politicalParties!.find.mockReturnValue(
      makeCursor([
        { _id: "p1", sequentialId: 1, abbreviation: "DEM", economicPosition: -2 },
        { _id: "p2", sequentialId: 2, abbreviation: "REP", economicPosition: 2 },
      ])
    );
    db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor([a, b]));
    db.collectionMocks.characters!.find.mockReturnValue(
      makeCursor([a, b].map((c) => ({ _id: c.characterId, userId: new ObjectId() })))
    );
    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);
    expect(db.collectionMocks.electionVoteTallies!.updateOne).toHaveBeenCalledWith(
      { electionId: election._id },
      expect.objectContaining({
        $set: expect.objectContaining({
          finalized: true,
          houseDistrictResult: expect.objectContaining({
            electionId: election._id.toString(),
            geometryAvailable: true,
            districts: expect.arrayContaining([
              expect.objectContaining({ id: "MT-01", winner: a._id.toString() }),
            ]),
          }),
        }),
      })
    );
  });
  it.each(["no-tally", "zero-votes", "no-eligible-candidates"] as const)(
    "records Japan's frozen chamber capacity when a race ends with %s",
    async (emptyPath) => {
      const election = makeElection({
        countryId: "JP",
        electionType: "shugiin",
        state: "KAN",
        totalSeats: 148,
        status: "completed",
        japanShugiinRules: {
          ruleVersion: "mixed-1994-v1",
          districtSeats: 85,
          listSeats: 63,
        },
      });
      const tally =
        emptyPath === "no-tally"
          ? null
          : makeTally(
              election._id,
              emptyPath === "zero-votes" ? {} : { [new ObjectId().toString()]: 10 }
            );

      await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

      expect(db.collectionMocks.countryGameStates!.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: "JP" }),
        {
          $set: {
            "jpShugiinResolvedRegionalRules.KAN": expect.objectContaining({
              ruleVersion: "mixed-1994-v1",
              totalSeats: 148,
              electionId: election._id.toString(),
            }),
          },
        }
      );
      expect(db.collectionMocks.elections!.updateOne).toHaveBeenCalledWith(
        { _id: election._id },
        expect.objectContaining({ $set: expect.objectContaining({ status: "resolved" }) })
      );
    }
  );

  it.each(["no-tally", "finalized-tally"] as const)(
    "keeps a Japan %s race retryable when its capacity write fails",
    async (path) => {
      const election = makeElection({
        countryId: "JP",
        electionType: "shugiin",
        state: "KAN",
        totalSeats: 148,
        status: "completed",
        japanShugiinRules: {
          ruleVersion: "mixed-1994-v1",
          districtSeats: 85,
          listSeats: 63,
        },
      });
      const tally = path === "no-tally" ? null : makeTally(election._id, {}, { finalized: true });
      db.collection("countryGameStates");
      db.collectionMocks.countryGameStates!.updateOne.mockRejectedValueOnce(
        new Error("capacity write interrupted")
      );

      await expect(
        resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW)
      ).rejects.toThrow("capacity write interrupted");
      const statuses = db.collectionMocks
        .elections!.updateOne.mock.calls.map(([, update]) => update.$set?.status)
        .filter(Boolean);
      expect(statuses.at(-1)).toBe("completed");

      await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN + 1, NOW);
      expect(db.collectionMocks.countryGameStates!.updateOne).toHaveBeenCalledTimes(2);
      const retriedStatuses = db.collectionMocks
        .elections!.updateOne.mock.calls.map(([, update]) => update.$set?.status)
        .filter(Boolean);
      expect(retriedStatuses.at(-1)).toBe("resolved");
    }
  );

  it("does not claim or seat a bound Duma ballot through the single-race resolver", async () => {
    const election = makeElection({
      countryId: "RU",
      electionType: "dumaDeputy",
      status: "completed",
      russianDumaRound: {
        cohortId: new ObjectId(),
        mandateSinceTurn: 129,
        tier: "constituency",
        registeredVoters: 100,
      },
    });
    expect(
      await resolveBulgarianElection(db as unknown as Db, election, undefined, 141, NOW)
    ).toEqual({ resolved: false, newsOutcomes: [] });
    expect(db.collectionMocks.elections!.updateOne).not.toHaveBeenCalled();
  });
  it("does not claim or seat a bound Council ballot through the single-race resolver", async () => {
    const election = makeElection({
      countryId: "RU",
      electionType: "federationCouncilMember",
      status: "completed",
      russianCouncilRound: {
        cohortId: new ObjectId(),
        mandateSinceTurn: 129,
        registeredVoters: 100,
        districtNumber: 1,
      },
    });
    expect(
      await resolveBulgarianElection(db as unknown as Db, election, undefined, 141, NOW)
    ).toEqual({ resolved: false, newsOutcomes: [] });
    expect(db.collectionMocks.elections!.updateOne).not.toHaveBeenCalled();
  });
  it.each([1, 2])(
    "seats the frozen Bulgarian national allocation in ordinary cycle %s",
    async (cycle) => {
      const election = makeElection({
        countryId: "BG",
        electionType: "nationalAssembly",
        state: "BG_SOF",
        cycle,
        electionYear: cycle === 1 ? 1991 : 1995,
        totalSeats: 5,
        status: "completed",
      });
      const ids = [new ObjectId(), new ObjectId(), new ObjectId()];
      const votes = [100, 80, 30];
      const parties = ["A", "B", "C"];
      const candidates = ids.map((id, index) => {
        const candidate = makeCandidate(election._id, {
          characterId: id,
          party: parties[index],
          isNPP: index > 0,
          nppId: index > 0 ? id : undefined,
        });
        candidate._id = id;
        return candidate;
      });
      const tally = makeTally(
        election._id,
        Object.fromEntries(ids.map((id, index) => [id.toString(), votes[index]]))
      );
      db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor(candidates));
      db.collectionMocks.characters!.find.mockReturnValue(
        makeCursor(ids.map((id) => ({ _id: id, userId: new ObjectId() })))
      );
      db.collectionMocks.npps!.find.mockReturnValue(
        makeCursor(ids.slice(1).map((id) => ({ _id: id, retiredAt: null })))
      );
      db.collection("countryState");
      db.collection("gameState");
      db.collectionMocks.gameState!.findOne.mockResolvedValue({
        _id: "current",
        preset: "1991-default",
      });
      db.collectionMocks.countryState!.findOne.mockResolvedValue({
        _id: "BG",
        governmentType: "parliamentaryRepublic",
      });

      await resolveBulgarianElection(
        db as unknown as Db,
        election,
        tally,
        CURRENT_TURN,
        NOW,
        null,
        undefined,
        { [ids[0].toHexString()]: 1, [ids[1].toHexString()]: 4, [ids[2].toHexString()]: 0 }
      );
      const officials = db.collectionMocks.electedOfficials!.insertOne.mock.calls.map(
        (call) => call[0] as { party: string; seatsHeld: number }
      );
      expect(officials.map(({ party, seatsHeld }) => [party, seatsHeld])).toEqual([
        ["A", 1],
        ["B", 4],
      ]);
    }
  );

  it("seats a 2027 Bulgarian regional race by proportional Hare allocation", async () => {
    const election = makeElection({
      countryId: "BG",
      electionType: "nationalAssembly",
      state: "BG31",
      cycle: 1,
      electionYear: 2030,
      totalSeats: 5,
      status: "completed",
    });
    const ids = [new ObjectId(), new ObjectId(), new ObjectId()];
    const votes = [100, 60, 45];
    const parties = ["A", "B", "C"];
    const candidates = ids.map((id, index) => {
      const candidate = makeCandidate(election._id, { characterId: id, party: parties[index] });
      candidate._id = id;
      return candidate;
    });
    const tally = makeTally(
      election._id,
      Object.fromEntries(ids.map((id, index) => [id.toString(), votes[index]]))
    );
    db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks.characters!.find.mockReturnValue(
      makeCursor(ids.map((id) => ({ _id: id, userId: new ObjectId() })))
    );
    db.collection("gameState");
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      _id: "current",
      preset: "2027-default",
    });

    await resolveBulgarianElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);
    const officials = db.collectionMocks.electedOfficials!.insertOne.mock.calls.map(
      (call) => call[0] as { party: string; seatsHeld: number }
    );
    expect(officials.map(({ party, seatsHeld }) => [party, seatsHeld])).toEqual([
      ["A", 2],
      ["B", 2],
      ["C", 1],
    ]);
  });

  it("resolves Japan district and list ballots separately and excludes a direct winner from the list", async () => {
    const election = makeElection({
      countryId: "JP",
      electionType: "shugiin",
      state: "KAN",
      totalSeats: 148,
      status: "completed",
      japanShugiinRules: {
        ruleVersion: "mixed-1994-v1",
        districtSeats: 85,
        listSeats: 63,
        authorizedOnTurn: 1,
        reformBillId: "bill-1994-reform",
      },
    });
    const directId = new ObjectId();
    const direct = Object.assign(
      makeCandidate(election._id, { party: "A", characterName: "District winner" }),
      { _id: directId, constituencyId: "JP-KAN-13-01", japanShugiinListOrder: 1 }
    );
    const listCandidates = Array.from({ length: 63 }, (_, index) => {
      const id = new ObjectId();
      return Object.assign(
        makeCandidate(election._id, { party: "A", characterName: `List nominee ${index + 1}` }),
        { _id: id, japanShugiinListOrder: index + 2 }
      );
    });
    const candidates = [direct, ...listCandidates];
    const districtVotes = Object.fromEntries(
      JP_SHUGIIN_1994_CONSTITUENCIES.filter((district) => district.regionId === "KAN").map(
        (district) => [
          district.id,
          district.id === direct.constituencyId ? { [directId.toString()]: 100 } : {},
        ]
      )
    );
    const totalVotes = Object.fromEntries(
      candidates.map((candidate) => [candidate._id.toString(), 0])
    );
    totalVotes[directId.toString()] = 100;
    const tally = makeTally(election._id, totalVotes, {
      candidateNames: Object.fromEntries(
        candidates.map((candidate) => [candidate._id.toString(), candidate.characterName])
      ),
      candidateParties: Object.fromEntries(
        candidates.map((candidate) => [candidate._id.toString(), "A"])
      ),
      japanShugiinConstituencyVotes: districtVotes,
      japanShugiinListVotes: { A: 1_000 },
    });
    db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks.characters!.find.mockReturnValue(
      makeCursor(
        candidates.map((candidate) => ({ _id: candidate.characterId, userId: new ObjectId() }))
      )
    );

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    const seated = db.collectionMocks.electedOfficials!.insertOne.mock.calls.map(
      ([official]) => official as { characterName: string; seatsHeld: number }
    );
    const directMandate = seated.find((official) => official.characterName === "District winner");
    expect(directMandate?.seatsHeld).toBe(1);
    expect(
      seated.filter((official) => official.characterName.startsWith("List nominee "))
    ).toHaveLength(63);
    expect(db.collectionMocks.countryGameStates!.updateOne).toHaveBeenCalledWith(
      {
        _id: "JP",
        $or: [
          { "jpShugiinResolvedRegionalRules.KAN.cycle": { $exists: false } },
          { "jpShugiinResolvedRegionalRules.KAN.cycle": { $lte: election.cycle } },
        ],
      },
      {
        $set: {
          "jpShugiinResolvedRegionalRules.KAN": {
            ruleVersion: "mixed-1994-v1",
            totalSeats: 148,
            districtSeats: 85,
            listSeats: 63,
            electionId: election._id.toString(),
            cycle: election.cycle,
            resolvedAtTurn: CURRENT_TURN,
          },
        },
      }
    );
  });

  it("loads zero-vote list nominees and generated NPP list seats, while pruning stale district IDs", async () => {
    const election = makeElection({
      countryId: "JP",
      electionType: "shugiin",
      state: "KAN",
      totalSeats: 148,
      status: "completed",
      japanShugiinRules: {
        ruleVersion: "mixed-1994-v1",
        districtSeats: 85,
        listSeats: 63,
        authorizedOnTurn: 1,
        reformBillId: "bill-1994-reform",
      },
    });
    const directNppId = new ObjectId();
    const retiredNppId = new ObjectId();
    const npps = [
      { _id: directNppId, name: "Generated direct NPP", party: "A" },
      { _id: retiredNppId, name: "Retired generated NPP", party: "B" },
    ].map(
      (row) =>
        ({
          _id: row._id,
          name: row.name,
          countryId: "JP",
          homeState: "KAN",
          party: row.party,
          politicalInfluence: 50,
          favorability: 50,
          policies: { economic: 0, social: 0 },
          currentOffice: null,
          personality: { loyalty: 50, ambition: 50, stubbornness: 50 },
          generatedAt: NOW,
          retiredAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        }) as NPP
    );
    const generatedCandidates: ElectionCandidate[] = [];
    db.collectionMocks.electionCandidates!.insertOne.mockImplementation(
      async (candidate: ElectionCandidate) => {
        generatedCandidates.push(candidate);
        return { insertedId: candidate._id };
      }
    );
    const nppContext: NPPContext = {
      now: NOW,
      db: db as unknown as Db,
      allNPPs: npps,
      nppMap: new Map(npps.map((npp) => [npp._id.toString(), npp])),
      openPrimaries: [election],
      nppCandidacies: new Set(),
      candidatesByElection: new Map([[election._id.toString(), []]]),
      nppOfficials: [],
      officialsByNPP: new Map(),
      activeBills: [],
      billWhips: new Map(),
      activeStateBills: [],
      stateBillWhips: new Map(),
      statePartyOrgs: new Map(),
      partyByCompositeKey: new Map(),
      partyCountries: new Map(),
      legislationTypeMap: new Map(),
      stateDemographicsMap: new Map(),
      statesById: new Map(),
      currentTurn: CURRENT_TURN,
      preset: "1991-default",
    };
    expect(await processElectionEntry(nppContext)).toBe(2);
    expect(generatedCandidates).toHaveLength(2);
    const zeroVotePlayer = Object.assign(
      makeCandidate(election._id, { party: "A", characterName: "Zero-vote list nominee" }),
      { japanShugiinListOrder: 1 }
    );
    const directNpp = generatedCandidates.find((candidate) => candidate.party === "A")!;
    const retiredNpp = generatedCandidates.find((candidate) => candidate.party === "B")!;
    const candidates = [zeroVotePlayer, ...generatedCandidates];
    const staleBallotId = new ObjectId().toString();
    const firstDistrict = JP_SHUGIIN_1994_CONSTITUENCIES.find(
      (district) => district.regionId === "KAN"
    )!;
    const tallied = accumulateJapanBallots({
      regionId: "KAN",
      candidates: [
        {
          candidateId: directNpp._id.toString(),
          partyId: "A",
          isNPP: true,
          votes: 8_500,
        },
        {
          candidateId: retiredNpp._id.toString(),
          partyId: "B",
          isNPP: true,
          votes: 0,
        },
      ],
      listVoteIncrements: { A: 8_500 },
    });
    const districtVotes = tallied.constituencyVotes;
    districtVotes[firstDistrict.id][staleBallotId] = 1_000_000;
    const tally = makeTally(
      election._id,
      {},
      {
        candidateParties: { [staleBallotId]: "A" },
        japanShugiinConstituencyVotes: districtVotes,
        japanShugiinListVotes: tallied.listVotes,
      }
    );
    db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks.characters!.find.mockReturnValue(
      makeCursor([{ _id: zeroVotePlayer.characterId, userId: new ObjectId() }])
    );
    db.collectionMocks.npps!.find.mockReturnValue(makeCursor([npps[0]]));

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    expect(db.collectionMocks.electionCandidates!.find).toHaveBeenCalledWith(
      expect.objectContaining({
        electionId: election._id,
        status: "active",
        $or: expect.arrayContaining([
          { isNPP: true },
          { japanShugiinListOrder: { $exists: true } },
        ]),
      })
    );
    const seated = db.collectionMocks.electedOfficials!.insertOne.mock.calls.map(
      ([official]) => official as { characterName: string; seatsHeld: number }
    );
    expect(
      seated.find((official) => official.characterName === "Zero-vote list nominee")?.seatsHeld
    ).toBe(1);
    expect(
      seated.find((official) => official.characterName === "Generated direct NPP")?.seatsHeld
    ).toBe(147);
    expect(seated.some((official) => official.characterName === "Retired generated NPP")).toBe(
      false
    );
  });

  it.each([true, false])(
    "seats Hungarian bounded NPC mandates and rejects multiple player seats (NPC: %s)",
    async (isNpc) => {
      const election = makeElection({
        countryId: "HU",
        electionType: "nationalAssembly",
        state: "HU_BUD",
        cycle: 6,
        electionYear: 2014,
        totalSeats: 8,
        status: "completed",
      });
      const ids = [new ObjectId(), new ObjectId()];
      const candidates = ids.map((id, index) => {
        const candidate = makeCandidate(election._id, {
          characterId: id,
          isNPP: index === 0 && isNpc,
          party: index === 0 ? "A" : "B",
        });
        candidate._id = id;
        return candidate;
      });
      const tally = makeTally(election._id, {
        [ids[0].toString()]: 100,
        [ids[1].toString()]: 100,
      });
      db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor(candidates));
      db.collectionMocks.characters!.find.mockReturnValue(
        makeCursor(ids.map((id) => ({ _id: id, userId: new ObjectId() })))
      );
      const resolution = resolveBulgarianElection(
        db as unknown as Db,
        election,
        tally,
        CURRENT_TURN,
        NOW,
        null,
        {
          [ids[0].toString()]: 7,
          [ids[1].toString()]: 1,
        }
      );
      if (!isNpc) {
        await expect(resolution).rejects.toThrow(
          "Hungary modern mandate has insufficient viable people"
        );
        expect(db.collectionMocks.electedOfficials!.insertOne).not.toHaveBeenCalled();
        return;
      }
      await resolution;
      const officials = db.collectionMocks.electedOfficials!.insertOne.mock.calls.map(
        (call) => call[0] as { party: string; seatsHeld: number }
      );
      expect(officials.map(({ party, seatsHeld }) => [party, seatsHeld])).toEqual([
        ["A", 7],
        ["B", 1],
      ]);
    }
  );

  // ── Edge case: already-finalized tally ──────────────────────────────────────

  it("recovers gracefully when tally is already finalized — marks election resolved without re-writing officials", async () => {
    const election = makeElection({ electionType: "senate", state: "CA" });
    const tally = makeTally(election._id, {}, { finalized: true });

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    expect(result.newsOutcomes).toHaveLength(0);

    // Should mark the election resolved
    expect(db.collectionMocks["elections"]!.updateOne).toHaveBeenCalledWith(
      { _id: election._id },
      expect.objectContaining({ $set: expect.objectContaining({ status: "resolved" }) })
    );

    // Should NOT write any elected officials (already done in a prior turn)
    expect(db.collectionMocks["electedOfficials"]!.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks["electedOfficials"]!.insertOne).not.toHaveBeenCalled();
  });

  it("routes finalized presidential results back through pending executive seating", async () => {
    const election = makeElection({ electionType: "president", status: "completed" });
    const tally = makeTally(election._id, {}, { finalized: true, executiveSeatingPending: true });
    const { resolvePresidentElection } = await import("./presidentResolution");
    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);
    expect(resolvePresidentElection).toHaveBeenCalledWith(db, election, tally, NOW, CURRENT_TURN);
    expect(db.collectionMocks.electionCandidates!.updateMany).not.toHaveBeenCalled();
  });

  it("withdraws stale candidacies after a finalized result resumes", async () => {
    const election = makeElection({ status: "completed" });
    const winner = makeCandidate(election._id);
    const loser = makeCandidate(election._id);
    const tally = makeTally(
      election._id,
      { [winner._id.toString()]: 70, [loser._id.toString()]: 30 },
      {
        finalized: true,
        seatsEstimate: { [winner._id.toString()]: 1, [loser._id.toString()]: 0 },
      }
    );
    db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor([winner, loser]));
    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);
    expect(db.collectionMocks.electionCandidates!.updateMany).toHaveBeenCalledWith(
      { electionId: election._id, status: "active" },
      { $set: { status: "withdrawn", withdrawnAt: NOW } }
    );
    expect(db.collectionMocks.electionCandidates!.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        electionId: { $ne: election._id },
        status: "active",
        candidacyException: { $ne: "us_presidential_primary" },
        $or: [{ characterId: { $in: [winner.characterId] } }, { nppId: { $in: [] } }],
      }),
      { $set: { status: "withdrawn", withdrawnAt: NOW } }
    );
    expect(db.collectionMocks.electedOfficials!.insertOne).not.toHaveBeenCalled();
  });

  it("spawns next house election cycle when recovering a finalized house tally", async () => {
    const election = makeElection({ electionType: "house", state: "CA" });
    const tally = makeTally(election._id, {}, { finalized: true });

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const { spawnHouseElection } = await import("@/lib/elections/resolution/electionSpawning");
    expect(spawnHouseElection).toHaveBeenCalledWith(db, election, NOW);
  });

  it("spawns next commons cycle when recovering a finalized commons tally", async () => {
    const election = makeElection({ electionType: "commons", state: "Bristol North West" });
    const tally = makeTally(election._id, {}, { finalized: true });

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const { spawnCommonsElection } = await import("@/lib/elections/resolution/electionSpawning");
    expect(spawnCommonsElection).toHaveBeenCalledWith(db, election, NOW);
  });

  it("spawns the next regular Commons cycle when recovering a finalized snap tally", async () => {
    const election = makeElection({
      electionType: "snap_commons",
      state: "Bristol North West",
      countryId: "UK",
    });
    const tally = makeTally(election._id, {}, { finalized: true });

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const { spawnCommonsElection } = await import("@/lib/elections/resolution/electionSpawning");
    expect(spawnCommonsElection).toHaveBeenCalledWith(db, election, NOW);
  });

  // ── Edge case: no tally ───────────────────────────────────────────────────

  it("marks election resolved (not a win) when tally is null", async () => {
    const election = makeElection({ electionType: "senate", state: "TX" });

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      null,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(false);
    expect(db.collectionMocks["elections"]!.updateOne).toHaveBeenCalledWith(
      { _id: election._id },
      expect.objectContaining({ $set: expect.objectContaining({ status: "resolved" }) })
    );
    // No officials written
    expect(db.collectionMocks["electedOfficials"]!.updateOne).not.toHaveBeenCalled();
  });

  it("clears commons officials and spawns next race when tally is null", async () => {
    const election = makeElection({
      electionType: "commons",
      state: "Bristol West",
      countryId: "UK",
    });

    // sweepStaleOffice reads electedOfficials — return empty so no sweep updates fire
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, null, CURRENT_TURN, NOW);

    // Should delete old officials for this constituency
    expect(db.collectionMocks["electedOfficials"]!.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({ officeType: "commons", state: "Bristol West" })
    );

    const { spawnCommonsElection } = await import("@/lib/elections/resolution/electionSpawning");
    expect(spawnCommonsElection).toHaveBeenCalledWith(db, election, NOW);
  });

  it("reopens House leadership and spawns the next cycle when a House election resolves with no tally", async () => {
    const election = makeElection({ electionType: "house", state: "CA-12" });

    await resolveOneGeneralElection(db as unknown as Db, election, null, CURRENT_TURN, NOW);

    const { spawnHouseElection } = await import("@/lib/elections/resolution/electionSpawning");
    const { triggerLeadershipElectionsAfterChamberVote } =
      await import("@/lib/congress/leadershipElections");
    expect(spawnHouseElection).toHaveBeenCalledWith(db, election, NOW);
    expect(triggerLeadershipElectionsAfterChamberVote).toHaveBeenCalledWith(db, "house", NOW);
  });

  // ── Edge case: zero votes ─────────────────────────────────────────────────

  it("finalizes tally and withdraws candidates when totalVotes sums to 0", async () => {
    const election = makeElection({ electionType: "senate", state: "OR", senateClass: 1 });
    const candidateId = new ObjectId().toString();
    const tally = makeTally(election._id, { [candidateId]: 0 });

    // No matching candidate in DB
    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([]));

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    expect(db.collectionMocks["electionVoteTallies"]!.updateOne).toHaveBeenCalledWith(
      { electionId: election._id },
      expect.objectContaining({ $set: expect.objectContaining({ finalized: true }) })
    );
    expect(db.collectionMocks["electionCandidates"]!.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ electionId: election._id, status: "active" }),
      expect.objectContaining({ $set: expect.objectContaining({ status: "withdrawn" }) })
    );
  });

  it("triggers leadership elections after zero-vote senate resolve", async () => {
    const election = makeElection({ electionType: "senate", state: "OR", senateClass: 1 });
    const tally = makeTally(election._id, {});
    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const { triggerLeadershipElectionsAfterChamberVote } =
      await import("@/lib/congress/leadershipElections");
    expect(triggerLeadershipElectionsAfterChamberVote).toHaveBeenCalledWith(db, "senate", NOW);
  });

  it("triggers leadership elections and spawns next cycle after zero-vote house resolve", async () => {
    const election = makeElection({ electionType: "house", state: "CA-12" });
    const tally = makeTally(election._id, {});
    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const { spawnHouseElection } = await import("@/lib/elections/resolution/electionSpawning");
    const { triggerLeadershipElectionsAfterChamberVote } =
      await import("@/lib/congress/leadershipElections");
    expect(spawnHouseElection).toHaveBeenCalledWith(db, election, NOW);
    expect(triggerLeadershipElectionsAfterChamberVote).toHaveBeenCalledWith(db, "house", NOW);
  });

  it("triggers Senate leadership elections when no ranked candidates remain", async () => {
    const election = makeElection({ electionType: "senate", state: "OR", senateClass: 1 });
    const tally = makeTally(election._id, { [new ObjectId().toString()]: 25 });
    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const { triggerLeadershipElectionsAfterChamberVote } =
      await import("@/lib/congress/leadershipElections");
    expect(triggerLeadershipElectionsAfterChamberVote).toHaveBeenCalledWith(db, "senate", NOW);
  });

  it("triggers House leadership elections when no ranked candidates remain", async () => {
    const election = makeElection({ electionType: "house", state: "CA-12" });
    const tally = makeTally(election._id, { [new ObjectId().toString()]: 25 });
    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const { spawnHouseElection } = await import("@/lib/elections/resolution/electionSpawning");
    const { triggerLeadershipElectionsAfterChamberVote } =
      await import("@/lib/congress/leadershipElections");
    expect(spawnHouseElection).toHaveBeenCalledWith(db, election, NOW);
    expect(triggerLeadershipElectionsAfterChamberVote).toHaveBeenCalledWith(db, "house", NOW);
  });

  // ── Snapshot recovery ────────────────────────────────────────────────────────

  it("recovers votes from the last turn snapshot when totalVotes is empty", async () => {
    const election = makeElection({ electionType: "senate", state: "PA" });

    // The tally keys are candidate document _id values (not characterId).
    // Create the candidate first so we can use its _id as the tally key.
    const characterId = new ObjectId();
    const candidateDocId = new ObjectId();
    const candidateDocIdStr = candidateDocId.toString();

    const tally = makeTally(
      election._id,
      {},
      {
        totalVotes: {}, // empty — should trigger snapshot recovery
        turnSnapshots: [
          {
            turn: 19,
            recordedAt: NOW,
            cumulativeVotes: { [candidateDocIdStr]: 500 },
            sharesPct: {},
          },
          {
            turn: 20,
            recordedAt: NOW,
            cumulativeVotes: { [candidateDocIdStr]: 1000 }, // last snapshot has the votes
            sharesPct: {},
          },
        ],
      }
    );

    // Candidate _id must match the tally key so the candidateMap lookup succeeds.
    const candidate = {
      _id: candidateDocId,
      electionId: election._id,
      characterId,
      characterName: "Recovery Candidate",
      party: "DEM",
      status: "active",
      isNPP: false,
      enteredAt: NOW,
    };

    const userId = new ObjectId();
    const character = { _id: characterId, userId, favorability: 55 };

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["characters"]!.find.mockReturnValue(makeCursor([character]));

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    // Election should be resolved and a winner written (1000 votes recovered from snapshot)
    expect(db.collectionMocks["elections"]!.updateOne).toHaveBeenCalledWith(
      { _id: election._id },
      expect.objectContaining({ $set: expect.objectContaining({ status: "resolved" }) })
    );
    // Winner should update characters currentOffice
    expect(db.collectionMocks["characters"]!.updateOne).toHaveBeenCalledWith(
      { _id: characterId },
      expect.objectContaining({
        $set: expect.objectContaining({
          currentOffice: expect.objectContaining({ type: "senate" }),
        }),
      })
    );
  });

  // ── Single-seat election resolution ─────────────────────────────────────────

  it("single-seat senate election: top vote-getter wins, loser's office is vacated", async () => {
    const election = makeElection({ electionType: "senate", state: "PA" });

    const winnerId = new ObjectId();
    const loserId = new ObjectId();
    const winnerTallyKey = winnerId.toString();
    const loserTallyKey = loserId.toString();

    const tally = makeTally(election._id, {
      [winnerTallyKey]: 1200,
      [loserTallyKey]: 800,
    });

    const winner = makeCandidate(election._id, {
      characterId: winnerId,
      party: "DEM",
      characterName: "Alice Winner",
    });
    winner._id = new ObjectId(winnerTallyKey);

    const loser = makeCandidate(election._id, {
      characterId: loserId,
      party: "GOP",
      characterName: "Bob Loser",
    });
    loser._id = new ObjectId(loserTallyKey);

    const winnerUserId = new ObjectId();
    const loserUserId = new ObjectId();
    const winnerChar = { _id: winnerId, userId: winnerUserId, favorability: 60 };
    const loserChar = { _id: loserId, userId: loserUserId, favorability: 45 };

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([winner, loser]));
    db.collectionMocks["characters"]!.find.mockReturnValue(makeCursor([winnerChar, loserChar]));

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    expect(result.newsOutcomes).toHaveLength(1);
    expect(result.newsOutcomes[0].winnerName).toBe("Alice Winner");
    expect(result.newsOutcomes[0].isPlayer).toBe(true);
    expect(db.collectionMocks.electionCandidates!.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        electionId: { $ne: election._id },
        candidacyException: { $ne: "us_presidential_primary" },
      }),
      expect.objectContaining({ $set: expect.objectContaining({ status: "withdrawn" }) })
    );

    // Winner: currentOffice set, careerHistory pushed
    const charUpdateCalls = db.collectionMocks["characters"]!.updateOne.mock.calls;
    const winnerSetCall = charUpdateCalls.find(
      (c) => c[0]?._id?.toString() === winnerId.toString() && c[1]?.$set?.currentOffice
    );
    expect(winnerSetCall).toBeDefined();
    expect(winnerSetCall![1].$set.currentOffice).toMatchObject({
      type: "senate",
      state: "PA",
    });

    // Loser: office vacated if they currently hold it
    const loserVacateCall = db.collectionMocks["characters"]!.updateMany.mock.calls.find(
      (c) =>
        (c[0]?._id?.$in ?? []).some((id: unknown) => id?.toString() === loserId.toString()) &&
        c[0]?.["currentOffice.type"] === "senate"
    );
    expect(loserVacateCall).toBeDefined();
    expect(loserVacateCall![1].$set.currentOffice).toBeNull();

    // Tally finalized
    expect(db.collectionMocks["electionVoteTallies"]!.updateOne).toHaveBeenCalledWith(
      { electionId: election._id },
      expect.objectContaining({ $set: expect.objectContaining({ finalized: true }) })
    );

    // Election resolved
    expect(db.collectionMocks["elections"]!.updateOne).toHaveBeenCalledWith(
      { _id: election._id },
      expect.objectContaining({ $set: expect.objectContaining({ status: "resolved" }) })
    );

    // Ticket #826 item 11: any still-pending debate challenge tied to this
    // election must be voided (not left to resolve on its own 12h real-time
    // deadline, well after the race is over).
    expect(db.collectionMocks["debateSessions"]!.updateMany).toHaveBeenCalledWith(
      { electionId: election._id, status: "awaitingStrategies" },
      expect.objectContaining({
        $set: expect.objectContaining({ status: "expired", resolveReason: "election_ended" }),
      })
    );

    // Campaigns cleaned up
    expect(db.collectionMocks["campaigns"]!.deleteMany).toHaveBeenCalledWith({
      electionId: election._id,
    });
  });

  it("seats an Irish uachtaran winner and clears the previous office holder", async () => {
    const election = makeElection({
      countryId: "IE",
      electionType: "uachtaran",
      state: "IE",
      totalSeats: 1,
    });
    const incumbentId = new ObjectId();
    const winnerNppId = new ObjectId();
    const candidateId = new ObjectId();
    const tally = makeTally(election._id, { [candidateId.toString()]: 1_000 });
    const candidate = makeCandidate(election._id, {
      isNPP: true,
      nppId: winnerNppId,
      party: "fianna_fail",
      characterName: "New Uachtaran",
    });
    candidate._id = candidateId;

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["npps"]!.find.mockReturnValue(
      makeCursor([
        {
          _id: winnerNppId,
          countryId: "IE",
          name: "New Uachtaran",
          currentOffice: null,
        },
      ])
    );
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue({
      _id: new ObjectId(),
      countryId: "IE",
      officeType: "uachtaran",
      state: "IE",
      nppId: incumbentId,
      characterName: "Outgoing Uachtaran",
      party: "fine_gael",
      isNPP: true,
    });

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    expect(db.collectionMocks["npps"]!.updateOne).toHaveBeenCalledWith(
      {
        _id: incumbentId,
        "currentOffice.type": "uachtaran",
        "currentOffice.state": "IE",
      },
      { $set: { currentOffice: null, updatedAt: NOW } }
    );
    expect(db.collectionMocks["npps"]!.updateOne).toHaveBeenCalledWith(
      { _id: winnerNppId },
      {
        $set: {
          currentOffice: { type: "uachtaran", state: "IE", seatsHeld: 1 },
          party: "fianna_fail",
          updatedAt: NOW,
        },
      }
    );
    expect(db.collectionMocks["electedOfficials"]!.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        countryId: "IE",
        officeType: "uachtaran",
        state: "IE",
        nppId: winnerNppId,
        isNPP: true,
      })
    );
  });

  it("does not seat an NPP retired after filing", async () => {
    const election = makeElection({ electionType: "senate", state: "CA" });
    const nppId = new ObjectId();
    const candidate = makeCandidate(election._id, {
      isNPP: true,
      nppId,
      characterName: "Retired Senator",
    });
    const tally = makeTally(election._id, { [candidate._id.toString()]: 1_000 });

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["npps"]!.find.mockReturnValue(makeCursor([]));

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    expect(db.collectionMocks["npps"]!.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks["electedOfficials"]!.insertOne).not.toHaveBeenCalled();
  });

  it("seats a candidacy filed under a since-merged party into the party that absorbed it (ticket 1376)", async () => {
    const election = makeElection({ electionType: "senate", state: "OH" });
    const nppId = new ObjectId();
    const candidate = makeCandidate(election._id, {
      isNPP: true,
      nppId,
      party: "4",
      characterName: "Andre Ferguson",
    });
    const tally = makeTally(election._id, { [candidate._id.toString()]: 1_000 });
    const fpusaId = new ObjectId();
    const cupId = new ObjectId();

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["npps"]!.find.mockReturnValue(
      makeCursor([{ _id: nppId, retiredAt: null, currentOffice: null }])
    );
    db.collection("politicalParties");
    db.collectionMocks["politicalParties"]!.find.mockImplementation(
      (filter: Record<string, unknown>) =>
        makeCursor(
          "mergedIntoPartyId" in filter
            ? [{ _id: fpusaId, sequentialId: 4, mergedIntoPartyId: cupId }]
            : [{ _id: cupId, sequentialId: 5 }]
        )
    );

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    const nppSet = db.collectionMocks["npps"]!.updateOne.mock.calls.find(
      (c) => c[0]?._id?.toString() === nppId.toString() && c[1]?.$set?.currentOffice
    );
    expect(nppSet?.[1].$set.party).toBe("5");
    const official = db.collectionMocks["electedOfficials"]!.insertOne.mock.calls[0]?.[0];
    expect(official).toMatchObject({ party: "5", nppId });
  });

  it("winner notification is sent to the winning character's user", async () => {
    const election = makeElection({ electionType: "senate", state: "FL" });
    const winnerId = new ObjectId();
    const winnerTallyKey = winnerId.toString();
    const tally = makeTally(election._id, { [winnerTallyKey]: 500 });

    const winner = makeCandidate(election._id, {
      characterId: winnerId,
      party: "DEM",
      characterName: "Jane",
    });
    winner._id = new ObjectId(winnerTallyKey);

    const userId = new ObjectId();
    const winnerChar = { _id: winnerId, userId };

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([winner]));
    db.collectionMocks["characters"]!.find.mockReturnValue(makeCursor([winnerChar]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const { createNotifications } = await import("@/lib/notifications");
    const batched = vi.mocked(createNotifications).mock.calls.flatMap((c) => c[0]);
    expect(batched).toEqual(
      expect.arrayContaining([expect.objectContaining({ userId, type: "general_win" })])
    );
  });

  it("loss notification sent to the losing character; lost_election pushed to career history", async () => {
    const election = makeElection({ electionType: "senate", state: "OH" });
    const winnerId = new ObjectId();
    const loserId = new ObjectId();
    const winnerKey = winnerId.toString();
    const loserKey = loserId.toString();
    const tally = makeTally(election._id, { [winnerKey]: 900, [loserKey]: 400 });

    const winner = makeCandidate(election._id, {
      characterId: winnerId,
      party: "DEM",
      characterName: "Winner",
    });
    winner._id = new ObjectId(winnerKey);
    const loser = makeCandidate(election._id, {
      characterId: loserId,
      party: "GOP",
      characterName: "Loser",
    });
    loser._id = new ObjectId(loserKey);

    const loserUserId = new ObjectId();
    const loserChar = { _id: loserId, userId: loserUserId };
    const winnerChar = { _id: winnerId, userId: new ObjectId() };

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([winner, loser]));
    db.collectionMocks["characters"]!.find.mockReturnValue(makeCursor([winnerChar, loserChar]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const { createNotifications } = await import("@/lib/notifications");
    const batched = vi.mocked(createNotifications).mock.calls.flatMap((c) => c[0]);
    expect(batched).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: loserUserId, type: "general_loss" }),
      ])
    );

    // lost_election pushed to career history
    const charBulkCalls = db.collectionMocks["characters"]!.bulkWrite.mock.calls.flatMap(
      (call: unknown[]) =>
        (
          call[0] as Array<{
            updateOne?: { filter: Record<string, any>; update: Record<string, any> };
          }>
        ).flatMap((op) => (op.updateOne ? [[op.updateOne.filter, op.updateOne.update]] : []))
    );
    const careerPush = charBulkCalls.find(
      (c) =>
        c[0]?._id?.toString() === loserId.toString() &&
        c[1]?.$push?.careerHistory?.type === "lost_election"
    );
    expect(careerPush).toBeDefined();
  });

  // ── Incumbent clearing ───────────────────────────────────────────────────────

  it("clears incumbent character's currentOffice when a different candidate wins the seat", async () => {
    const election = makeElection({ electionType: "senate", state: "AZ" });
    const incumbentCharId = new ObjectId();
    const newWinnerId = new ObjectId();
    const winnerKey = newWinnerId.toString();
    const tally = makeTally(election._id, { [winnerKey]: 600 });

    const newWinner = makeCandidate(election._id, {
      characterId: newWinnerId,
      party: "DEM",
      characterName: "New Senator",
    });
    newWinner._id = new ObjectId(winnerKey);

    // Incumbent holds this seat
    const incumbent = {
      _id: new ObjectId(),
      officeType: "senate",
      state: "AZ",
      characterId: incumbentCharId,
      characterName: "Old Senator",
      party: "GOP",
      isNPP: false,
    };
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue(incumbent);

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([newWinner]));
    db.collectionMocks["characters"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    // Incumbent's currentOffice should be cleared
    const charUpdateCalls = db.collectionMocks["characters"]!.updateOne.mock.calls;
    const incumbentClear = charUpdateCalls.find(
      (c) =>
        c[0]?._id?.toString() === incumbentCharId.toString() && c[1]?.$set?.currentOffice === null
    );
    expect(incumbentClear).toBeDefined();
  });

  it("does NOT clear currentOffice when the same character wins re-election to the same seat", async () => {
    const election = makeElection({ electionType: "senate", state: "TX" });
    const charId = new ObjectId();
    const candKey = charId.toString();
    const tally = makeTally(election._id, { [candKey]: 800 });

    const candidate = makeCandidate(election._id, {
      characterId: charId,
      party: "GOP",
      characterName: "Incumbent",
    });
    candidate._id = new ObjectId(candKey);

    // Same person is the incumbent
    const incumbent = {
      _id: new ObjectId(),
      officeType: "senate",
      state: "TX",
      characterId: charId, // same character
      isNPP: false,
    };
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue(incumbent);
    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["characters"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    // Should NOT have cleared the incumbent's office
    const charUpdateCalls = db.collectionMocks["characters"]!.updateOne.mock.calls;
    const incumbentClear = charUpdateCalls.find(
      (c) =>
        c[0]?._id?.toString() === charId.toString() &&
        c[1]?.$set?.currentOffice === null &&
        !c[0]?.["currentOffice.type"] // only the explicit-clear path (not loser vacate)
    );
    expect(incumbentClear).toBeUndefined();
  });

  // ── NPP winner ────────────────────────────────────────────────────────────

  it("retains a selected Commons constituency when an MP wins re-election in the same region", async () => {
    const election = makeElection({ countryId: "UK", electionType: "commons", state: "NEE" });
    const charId = new ObjectId();
    const candidateKey = charId.toString();
    const tally = makeTally(election._id, { [candidateKey]: 800 });

    const candidate = makeCandidate(election._id, {
      characterId: charId,
      party: "1",
      characterName: "Returning MP",
    });
    candidate._id = new ObjectId(candidateKey);

    const currentOffice = {
      type: "commons",
      state: "NEE",
      seatsHeld: 1,
      constituency: "Newcastle upon Tyne Central and West",
      constituencyId: "E14001384",
    };

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: charId, userId: new ObjectId(), currentOffice }])
    );

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const charUpdateCalls = db.collectionMocks["characters"]!.updateOne.mock.calls;
    const winnerSetCall = charUpdateCalls.find(
      (c) => c[0]?._id?.toString() === charId.toString() && c[1]?.$set?.currentOffice
    );
    expect(winnerSetCall![1].$set.currentOffice).toMatchObject({
      type: "commons",
      state: "NEE",
      constituency: "Newcastle upon Tyne Central and West",
      constituencyId: "E14001384",
    });
    expect(winnerSetCall![1].$push.careerHistory.officeLabel).toBe(
      "Member of Parliament for Newcastle upon Tyne Central and West"
    );

    const officialInsert = db.collectionMocks["electedOfficials"]!.insertOne.mock.calls.find(
      (c) => c[0]?.officeType === "commons" && c[0]?.characterId?.toString() === charId.toString()
    );
    expect(officialInsert![0]).toMatchObject({
      constituency: "Newcastle upon Tyne Central and West",
      constituencyId: "E14001384",
    });
  });

  it("clears seatsHeld when a multi-seat holder vacates a prior bloc to win a different seat (no party:null orphan) — #951", async () => {
    // Winner currently holds a 14-seat commons bloc in NEE, then wins commons in
    // SEE. The old NEE bloc must be fully vacated: nulling only the holder while
    // leaving seatsHeld would strand a `party:null seatsHeld>0` orphan that the
    // seat tallies skip, silently deleting the party's representation.
    const election = makeElection({ countryId: "UK", electionType: "commons", state: "SEE" });
    const charId = new ObjectId();
    const candidateKey = charId.toString();
    const tally = makeTally(election._id, { [candidateKey]: 800 });

    const candidate = makeCandidate(election._id, {
      characterId: charId,
      party: "2",
      characterName: "Moving MP",
    });
    candidate._id = new ObjectId(candidateKey);

    const currentOffice = { type: "commons", state: "NEE", seatsHeld: 14 };

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: charId, userId: new ObjectId(), currentOffice }])
    );

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const vacateCall = db.collectionMocks["electedOfficials"]!.updateMany.mock.calls.find(
      (c) => c[0]?.characterId?.toString() === charId.toString()
    );
    expect(vacateCall, "expected a vacate updateMany for the moving MP").toBeDefined();
    expect(vacateCall![1].$set).toMatchObject({ party: undefined, isNPP: false });
    expect(vacateCall![1].$unset).toMatchObject({ seatsHeld: "" });
  });

  it("preserves a sitting national executive's currentOffice when they win a legislative seat", async () => {
    const election = makeElection({ countryId: "JP", electionType: "shugiin", state: "tokyo" });
    const charId = new ObjectId();
    const candidateKey = charId.toString();
    const tally = makeTally(election._id, { [candidateKey]: 800 });

    const candidate = makeCandidate(election._id, {
      characterId: charId,
      party: "LDP",
      characterName: "PM Candidate",
    });
    candidate._id = new ObjectId(candidateKey);

    const currentOffice = {
      type: "primeMinister",
      state: "osaka",
      constituency: "Osaka 1",
      constituencyId: "osaka-1",
    };

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: charId, userId: new ObjectId(), currentOffice }])
    );

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const charUpdateCalls = db.collectionMocks["characters"]!.updateOne.mock.calls;
    const winnerSetCall = charUpdateCalls.find(
      (c) => c[0]?._id?.toString() === charId.toString() && c[1]?.$set?.currentOffice
    );
    // PM keeps their executive office type but adopts the new constituency.
    expect(winnerSetCall![1].$set.currentOffice).toMatchObject({
      type: "primeMinister",
      state: "tokyo",
    });

    // The legislative seat is still recorded in electedOfficials.
    const officialInsert = db.collectionMocks["electedOfficials"]!.insertOne.mock.calls.find(
      (c) => c[0]?.officeType === "shugiin" && c[0]?.characterId?.toString() === charId.toString()
    );
    expect(officialInsert![0]).toMatchObject({
      officeType: "shugiin",
      state: "tokyo",
    });
  });

  it("NPP winner gets currentOffice updated on npps collection, not characters", async () => {
    const election = makeElection({ electionType: "senate", state: "IA" });
    const nppId = new ObjectId();
    const candId = new ObjectId();
    const candKey = candId.toString();
    const tally = makeTally(election._id, { [candKey]: 700 });

    const nppCandidate = {
      _id: candId,
      electionId: election._id,
      characterId: undefined,
      characterName: "NPP Senator",
      party: "DEM",
      status: "active",
      isNPP: true,
      nppId,
      enteredAt: NOW,
    };

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([nppCandidate]));
    db.collectionMocks["npps"]!.find.mockReturnValue(
      makeCursor([{ _id: nppId, currentOffice: null }])
    );

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);
    expect(result.newsOutcomes[0]?.isPlayer).toBe(false);

    // NPP updated
    expect(db.collectionMocks["npps"]!.updateOne).toHaveBeenCalledWith(
      { _id: nppId },
      expect.objectContaining({
        $set: expect.objectContaining({
          currentOffice: expect.objectContaining({ type: "senate" }),
        }),
      })
    );

    // Characters NOT updated for the winner
    const charUpdateCalls = db.collectionMocks["characters"]!.updateOne.mock.calls;
    const winnerCharUpdate = charUpdateCalls.find(
      (c) => c[1]?.$set?.currentOffice?.type === "senate"
    );
    expect(winnerCharUpdate).toBeUndefined();

    // No win notification (NPPs don't get notified)
    const { createNotifications } = await import("@/lib/notifications");
    const batched = vi.mocked(createNotifications).mock.calls.flatMap((c) => c[0]);
    expect(batched).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "general_win" })])
    );
  });

  // ── Multi-seat election (house) ──────────────────────────────────────────

  it("house election clears existing officials before writing new seats", async () => {
    const election = makeElection({
      electionType: "house",
      state: "CA-12",
      totalSeats: 10,
    });

    const cand1Id = new ObjectId();
    const cand2Id = new ObjectId();
    const tally = makeTally(election._id, {
      [cand1Id.toString()]: 6000,
      [cand2Id.toString()]: 4000,
    });

    const cand1 = makeCandidate(election._id, {
      characterId: cand1Id,
      party: "DEM",
      characterName: "Candidate A",
    });
    cand1._id = new ObjectId(cand1Id.toString());

    const cand2 = makeCandidate(election._id, {
      characterId: cand2Id,
      party: "GOP",
      characterName: "Candidate B",
    });
    cand2._id = new ObjectId(cand2Id.toString());

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([cand1, cand2]));
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([
        { _id: cand1Id, userId: new ObjectId() },
        { _id: cand2Id, userId: new ObjectId() },
      ])
    );

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);

    // Should delete all current officials for this house seat before inserting new ones
    expect(db.collectionMocks["electedOfficials"]!.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({ officeType: "house", state: "CA-12" })
    );

    // Winners inserted (not upserted) for multi-seat
    expect(db.collectionMocks["electedOfficials"]!.insertOne).toHaveBeenCalled();

    // Post-election: leadership elections triggered
    const { triggerLeadershipElectionsAfterChamberVote } =
      await import("@/lib/congress/leadershipElections");
    expect(triggerLeadershipElectionsAfterChamberVote).toHaveBeenCalledWith(db, "house", NOW);

    // Next cycle spawned
    const { spawnHouseElection } = await import("@/lib/elections/resolution/electionSpawning");
    expect(spawnHouseElection).toHaveBeenCalledWith(db, election, NOW);
  });

  it("uses ordinary vote shares for a DDR chamber after democratic regime change", async () => {
    const election = makeElection({
      countryId: "DD",
      electionType: "volkskammerDeputy",
      state: "BEO",
      totalSeats: 100,
    });
    const minorityId = new ObjectId();
    const majorityId = new ObjectId();
    const tally = makeTally(election._id, {
      [minorityId.toString()]: 10_000,
      [majorityId.toString()]: 90_000,
    });
    const minority = makeCandidate(election._id, {
      characterId: minorityId,
      party: "1",
      characterName: "Former Ruling Candidate",
    });
    minority._id = minorityId;
    const majority = makeCandidate(election._id, {
      characterId: majorityId,
      party: "2",
      characterName: "Majority Candidate",
    });
    majority._id = majorityId;
    db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor([minority, majority]));
    db.collectionMocks.characters!.find.mockReturnValue(
      makeCursor([
        { _id: minorityId, userId: new ObjectId() },
        { _id: majorityId, userId: new ObjectId() },
      ])
    );
    db.collection("countryState");
    db.collectionMocks.countryState!.findOne.mockResolvedValue({
      _id: "DD",
      governmentType: "parliamentaryRepublic",
      rulingPartyId: null,
      opsVoteMultipliers: null,
      hasLeaderConfidenceModel: false,
    });

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const officials = db.collectionMocks.electedOfficials!.insertOne.mock.calls.map(
      (call) => call[0] as { party: string; seatsHeld: number }
    );
    expect(officials.find((official) => official.party === "1")?.seatsHeld).toBe(10);
    expect(officials.find((official) => official.party === "2")?.seatsHeld).toBe(90);
  });

  it.each([
    {
      governmentType: "onePartyState",
      rulingVotes: 90_000,
      challengerVotes: 10_000,
      seats: [83, 17],
    },
    {
      governmentType: "onePartyState",
      rulingVotes: 10_000,
      challengerVotes: 90_000,
      seats: [83, 17],
    },
    {
      governmentType: "parliamentaryRepublic",
      rulingVotes: 90_000,
      challengerVotes: 10_000,
      seats: [90, 10],
    },
    {
      governmentType: "parliamentaryRepublic",
      rulingVotes: 10_000,
      challengerVotes: 90_000,
      seats: [10, 90],
    },
  ])(
    "records DD $governmentType seats and player/NPP offices after a $rulingVotes/$challengerVotes vote",
    async ({ governmentType, rulingVotes, challengerVotes, seats }) => {
      const election = makeElection({
        countryId: "DD",
        electionType: "volkskammerDeputy",
        state: "BEO",
        totalSeats: 100,
      });
      const rulingNppId = new ObjectId();
      const challengerCharacterId = new ObjectId();
      const ruling = makeCandidate(election._id, {
        isNPP: true,
        nppId: rulingNppId,
        party: "1",
        characterName: "Ruling NPP",
      });
      const challenger = makeCandidate(election._id, {
        characterId: challengerCharacterId,
        party: "2",
        characterName: "Player Challenger",
      });
      const tally = makeTally(election._id, {
        [ruling._id.toString()]: rulingVotes,
        [challenger._id.toString()]: challengerVotes,
      });
      db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor([ruling, challenger]));
      db.collectionMocks.npps!.find.mockReturnValue(
        makeCursor([{ _id: rulingNppId, currentOffice: null }])
      );
      db.collectionMocks.characters!.find.mockReturnValue(
        makeCursor([{ _id: challengerCharacterId, userId: new ObjectId(), currentOffice: null }])
      );
      db.collection("countryState");
      db.collectionMocks.countryState!.findOne.mockResolvedValue({
        _id: "DD",
        governmentType,
        rulingPartyId: "1",
        opsVoteMultipliers: null,
        hasLeaderConfidenceModel: false,
      });

      const result = await resolveOneGeneralElection(
        db as unknown as Db,
        election,
        tally,
        CURRENT_TURN,
        NOW
      );
      expect(result.resolved).toBe(true);
      expect(db.collectionMocks.electedOfficials!.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({ officeType: "volkskammerDeputy", state: "BEO" })
      );
      const officialRows = db.collectionMocks.electedOfficials!.insertOne.mock.calls.map(
        (call) =>
          call[0] as { party: string; seatsHeld: number; characterId?: ObjectId; nppId?: ObjectId }
      );
      expect(officialRows).toHaveLength(2);
      expect(officialRows.map((row) => row.seatsHeld).sort((a, b) => b - a)).toEqual(
        [...seats].sort((a, b) => b - a)
      );
      expect(officialRows.find((row) => row.party === "1")).toMatchObject({
        seatsHeld: seats[0],
        nppId: rulingNppId,
      });
      expect(officialRows.find((row) => row.party === "2")).toMatchObject({
        seatsHeld: seats[1],
        characterId: challengerCharacterId,
      });
      expect(db.collectionMocks.npps!.updateOne).toHaveBeenCalledWith(
        { _id: rulingNppId },
        expect.objectContaining({
          $set: expect.objectContaining({
            currentOffice: expect.objectContaining({
              type: "volkskammerDeputy",
              seatsHeld: seats[0],
            }),
          }),
        })
      );
      expect(db.collectionMocks.characters!.updateOne).toHaveBeenCalledWith(
        { _id: challengerCharacterId },
        expect.objectContaining({
          $set: expect.objectContaining({
            currentOffice: expect.objectContaining({
              type: "volkskammerDeputy",
              seatsHeld: seats[1],
            }),
          }),
        })
      );
      expect(db.collectionMocks.elections!.updateOne).toHaveBeenCalledWith(
        { _id: election._id },
        expect.objectContaining({ $set: expect.objectContaining({ status: "resolved" }) })
      );
    }
  );

  it.each([
    "supremeSovietDeputy",
    "unionCongressDeputy",
    "congressDeputy",
    "stateDuma",
    "snap_stateDuma",
  ])("passes the actual Russian %s cycle to the constitution-aware reset", async (electionType) => {
    const election = makeElection({
      countryId: "RU",
      electionType,
      state: "RU_WEST",
      cycle: 4,
      totalSeats: 1,
    });
    const id = new ObjectId();
    const candidate = makeCandidate(election._id, { characterId: id, party: "2" });
    const tally = makeTally(election._id, { [candidate._id.toString()]: 100 });
    db.collectionMocks.electionCandidates!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks.characters!.find.mockReturnValue(
      makeCursor([{ _id: id, userId: new ObjectId(), currentOffice: null }])
    );
    db.collection("countryState");
    db.collectionMocks.countryState!.findOne.mockResolvedValue({
      _id: "RU",
      governmentType: "parliamentaryRepublic",
      rulingPartyId: null,
      opsVoteMultipliers: null,
      hasLeaderConfidenceModel: false,
    });
    db.collectionMocks.elections!.countDocuments.mockResolvedValue(0);
    await resolveBulgarianElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);
    const { handleRuConvocationReset } = await import("@/lib/countries/ru/ruConvocation");
    expect(handleRuConvocationReset).toHaveBeenCalledWith(db, 4, NOW, electionType);
    expect(db.collectionMocks.elections!.countDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        countryId: "RU",
        electionType,
        cycle: 4,
        status: { $in: ["upcoming", "active", "completed"] },
      })
    );
  });

  // ── President: delegates to resolvePresidentElection ────────────────────

  it("president election delegates to resolvePresidentElection and marks election resolved", async () => {
    const election = makeElection({ electionType: "president", state: "US" });
    const tally = makeTally(election._id, { [new ObjectId().toString()]: 1000 });

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    const { resolvePresidentElection } =
      await import("@/lib/elections/resolution/presidentResolution");
    expect(resolvePresidentElection).toHaveBeenCalledWith(db, election, tally, NOW, CURRENT_TURN);
    expect(result.resolved).toBe(true);

    // Election marked resolved
    expect(db.collectionMocks["elections"]!.updateOne).toHaveBeenCalledWith(
      { _id: election._id },
      expect.objectContaining({ $set: expect.objectContaining({ status: "resolved" }) })
    );

    // Should NOT have written elected officials directly (president resolution handles that)
    expect(db.collectionMocks["electedOfficials"]!.updateOne).not.toHaveBeenCalled();
  });

  it("president election stays completed when resolvePresidentElection returns false", async () => {
    const election = makeElection({ electionType: "president", state: "US" });
    const tally = makeTally(election._id, { [new ObjectId().toString()]: 1000 });

    const { resolvePresidentElection } =
      await import("@/lib/elections/resolution/presidentResolution");
    vi.mocked(resolvePresidentElection).mockResolvedValueOnce(false);

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(false);
    const resolvedStatusUpdates = db.collectionMocks["elections"]!.updateOne.mock.calls.filter(
      ([, update]) => (update as { $set?: { status?: string } }).$set?.status === "resolved"
    );
    expect(resolvedStatusUpdates).toHaveLength(0);
  });

  // ── Commons sweep ─────────────────────────────────────────────────────────

  it("sweeps stale commons office for characters no longer in electedOfficials after resolve", async () => {
    const election = makeElection({
      electionType: "commons",
      state: "Bristol West",
      countryId: "UK",
    });

    const winnerId = new ObjectId();
    const candKey = winnerId.toString();
    const tally = makeTally(election._id, { [candKey]: 400 });

    const winner = makeCandidate(election._id, {
      characterId: winnerId,
      party: "LAB",
      characterName: "MP Winner",
    });
    winner._id = new ObjectId(candKey);

    const userId = new ObjectId();
    const winnerChar = { _id: winnerId, userId };

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([winner]));
    db.collectionMocks["characters"]!.find.mockReturnValue(makeCursor([winnerChar]));

    // sweepStaleOffice reads current electedOfficials — return the winner
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(
      makeCursor([
        { officeType: "commons", state: "Bristol West", characterId: winnerId, nppId: null },
      ])
    );

    const result = await resolveOneGeneralElection(
      db as unknown as Db,
      election,
      tally,
      CURRENT_TURN,
      NOW
    );

    expect(result.resolved).toBe(true);

    // characters.updateMany called to clear stale commons office claimants (sweep)
    const charUpdateManyCalls = db.collectionMocks["characters"]!.updateMany.mock.calls;
    const sweepCall = charUpdateManyCalls.find(
      (c) =>
        c[0]?.["currentOffice.type"] === "commons" &&
        c[0]?.["currentOffice.state"] === "Bristol West" &&
        c[1]?.$set?.currentOffice === null
    );
    expect(sweepCall).toBeDefined();

    // Next cycle spawned
    const { spawnCommonsElection } = await import("@/lib/elections/resolution/electionSpawning");
    expect(spawnCommonsElection).toHaveBeenCalledWith(db, election, NOW);
  });

  // ── Senate class scoping ─────────────────────────────────────────────────

  it("senate election includes senateClass in electedOfficials write", async () => {
    const election = makeElection({
      electionType: "senate",
      state: "PA",
      senateClass: 2,
    } as Partial<Election>);

    const charId = new ObjectId();
    const candKey = charId.toString();
    const tally = makeTally(election._id, { [candKey]: 1000 });

    const candidate = makeCandidate(election._id, {
      characterId: charId,
      party: "DEM",
      characterName: "Senator",
    });
    candidate._id = new ObjectId(candKey);

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: charId, userId: new ObjectId() }])
    );

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const officialInsertCalls = db.collectionMocks["electedOfficials"]!.insertOne.mock.calls;
    const insertCall = officialInsertCalls.find(
      (c) => c[0]?.officeType === "senate" && c[0]?.state === "PA" && c[0]?.senateClass === 2
    );
    expect(insertCall).toBeDefined();
  });

  // ── Snap-election office normalization ───────────────────────────────────
  //
  // A snap_commons winner holds officeType "commons" (not "snap_commons") —
  // the snap designation lives on the ELECTION record, the resulting SEAT is
  // identical to a regular-cycle seat. These tests protect against regressions
  // where downstream officeType queries miss snap winners.

  it("snap_commons winner is written with officeType 'commons', not 'snap_commons'", async () => {
    const election = makeElection({
      electionType: "snap_commons",
      state: "Bristol West",
      countryId: "UK",
    });
    const winnerId = new ObjectId();
    const candKey = winnerId.toString();
    const tally = makeTally(election._id, { [candKey]: 400 });
    const winner = makeCandidate(election._id, {
      characterId: winnerId,
      party: "LAB",
      characterName: "Snap Winner",
    });
    winner._id = new ObjectId(candKey);

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([winner]));
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: winnerId, userId: new ObjectId() }])
    );
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    // Multi-seat inserts the winner into electedOfficials via insertOne
    const inserts = db.collectionMocks["electedOfficials"]!.insertOne.mock.calls;
    const snapInsert = inserts.find((c) => c[0]?.state === "Bristol West");
    expect(snapInsert).toBeDefined();
    expect(snapInsert![0].officeType).toBe("commons"); // NOT "snap_commons"

    // Winner's character currentOffice set to type "commons"
    const charUpdates = db.collectionMocks["characters"]!.updateOne.mock.calls;
    const winnerUpdate = charUpdates.find(
      (c) => String(c[0]?._id) === String(winnerId) && c[1]?.$set?.currentOffice?.type === "commons"
    );
    expect(winnerUpdate).toBeDefined();

    const { spawnCommonsElection } = await import("@/lib/elections/resolution/electionSpawning");
    expect(spawnCommonsElection).toHaveBeenCalledWith(db, election, NOW);
  });

  it("snap_commons deleteMany wipes 'commons' officials (not 'snap_commons')", async () => {
    const election = makeElection({
      electionType: "snap_commons",
      state: "Bristol West",
      countryId: "UK",
    });
    // null tally path so multiSeatOfficialFilter gets exercised for the sweep
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, null, CURRENT_TURN, NOW);

    const deleteCalls = db.collectionMocks["electedOfficials"]!.deleteMany.mock.calls;
    const deleteWithCommons = deleteCalls.find(
      (c) => c[0]?.officeType === "commons" && c[0]?.state === "Bristol West"
    );
    expect(deleteWithCommons).toBeDefined();
    // Should NOT match on the raw snap type
    const deleteWithSnap = deleteCalls.find((c) => c[0]?.officeType === "snap_commons");
    expect(deleteWithSnap).toBeUndefined();

    const { spawnCommonsElection } = await import("@/lib/elections/resolution/electionSpawning");
    expect(spawnCommonsElection).toHaveBeenCalledWith(db, election, NOW);
  });

  it("snap_shugiin winner is written with officeType 'shugiin', not 'snap_shugiin'", async () => {
    const election = makeElection({
      electionType: "snap_shugiin",
      state: "tokyo",
      countryId: "JP",
    });
    const winnerId = new ObjectId();
    const candKey = winnerId.toString();
    const tally = makeTally(election._id, { [candKey]: 500 });
    const winner = makeCandidate(election._id, {
      characterId: winnerId,
      party: "LDP",
      characterName: "Snap Winner",
    });
    winner._id = new ObjectId(candKey);

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([winner]));
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: winnerId, userId: new ObjectId() }])
    );
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(makeCursor([]));

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const inserts = db.collectionMocks["electedOfficials"]!.insertOne.mock.calls;
    const snapInsert = inserts.find((c) => c[0]?.state === "tokyo");
    expect(snapInsert).toBeDefined();
    expect(snapInsert![0].officeType).toBe("shugiin"); // NOT "snap_shugiin"
  });

  // ── Defense-in-depth: never seat a hard-deleted character ───────────────────
  it("does not seat a candidate whose character was hard-deleted; the seat falls to the next eligible candidate", async () => {
    const election = makeElection({ electionType: "senate", state: "IL", senateClass: 3 });

    const deletedWinnerId = new ObjectId();
    const liveRunnerUpId = new ObjectId();
    const deletedKey = deletedWinnerId.toString();
    const liveKey = liveRunnerUpId.toString();

    // The deleted candidate out-polls the live one — but must NOT be seated.
    const tally = makeTally(election._id, { [deletedKey]: 2000, [liveKey]: 800 });

    const deletedWinner = makeCandidate(election._id, {
      characterId: deletedWinnerId,
      party: "3",
      characterName: "Ron Paul",
    });
    deletedWinner._id = new ObjectId(deletedKey);
    const liveRunnerUp = makeCandidate(election._id, {
      characterId: liveRunnerUpId,
      party: "1",
      characterName: "Live Challenger",
    });
    liveRunnerUp._id = new ObjectId(liveKey);

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(
      makeCursor([deletedWinner, liveRunnerUp])
    );
    // Only the live challenger's character document still exists.
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: liveRunnerUpId, userId: new ObjectId() }])
    );

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const inserts = db.collectionMocks["electedOfficials"]!.insertOne.mock.calls;
    const seatInsert = inserts.find((c) => c[0]?.officeType === "senate");
    expect(seatInsert).toBeDefined();
    // The live runner-up takes the seat...
    expect(seatInsert![0].characterId?.toString()).toBe(liveRunnerUpId.toString());
    expect(seatInsert![0].characterName).toBe("Live Challenger");
    // ...and no elected-official row may reference the deleted character.
    const phantom = inserts.find(
      (c) => c[0]?.characterId?.toString() === deletedWinnerId.toString()
    );
    expect(phantom).toBeUndefined();
  });

  // ── Root cause: winning a seat must clear other live candidacies ─────────────
  it("withdraws the winner's still-active candidacies in other elections", async () => {
    const election = makeElection({ electionType: "senate", state: "IL", senateClass: 2 });
    const winnerId = new ObjectId();
    const winnerKey = winnerId.toString();
    const tally = makeTally(election._id, { [winnerKey]: 1500 });
    const winner = makeCandidate(election._id, {
      characterId: winnerId,
      party: "3",
      characterName: "Two-Seat Tom",
    });
    winner._id = new ObjectId(winnerKey);

    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([winner]));
    db.collectionMocks["characters"]!.find.mockReturnValue(
      makeCursor([{ _id: winnerId, userId: new ObjectId() }])
    );

    await resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);

    const updates = db.collectionMocks["electionCandidates"]!.updateMany.mock.calls;
    const otherRaceWithdraw = updates.find(
      (c) =>
        c[0]?.electionId?.$ne?.toString() === election._id.toString() &&
        c[0]?.status === "active" &&
        c[1]?.$set?.status === "withdrawn"
    );
    expect(otherRaceWithdraw).toBeDefined();
    // Scoped to the winner's identity.
    const orClause = otherRaceWithdraw![0].$or as Array<Record<string, unknown>>;
    expect(
      orClause.some(
        (o) => (o.characterId as { $in?: ObjectId[] })?.$in?.[0]?.toString() === winnerId.toString()
      )
    ).toBe(true);
  });

  // ── Replay safety ────────────────────────────────────────────────────────────

  it("a second run of the same election applies career entries, retirement and notices once", async () => {
    const election = makeElection({
      electionType: "senate",
      state: "OH",
      senateClass: 3,
      status: "completed",
    } as Partial<Election>);
    const winnerId = new ObjectId();
    const loserId = new ObjectId();
    const tally = makeTally(election._id, {
      [winnerId.toString()]: 900,
      [loserId.toString()]: 400,
    });
    const winner = makeCandidate(election._id, { characterId: winnerId, party: "DEM" });
    winner._id = new ObjectId(winnerId.toString());
    const loser = makeCandidate(election._id, { characterId: loserId, party: "GOP" });
    loser._id = new ObjectId(loserId.toString());
    db.collectionMocks["electionCandidates"]!.find.mockReturnValue(makeCursor([winner, loser]));
    const characters = [
      { _id: winnerId, userId: new ObjectId(), careerHistory: [] as Record<string, any>[] },
      { _id: loserId, userId: new ObjectId(), careerHistory: [] as Record<string, any>[] },
    ];
    db.collectionMocks["characters"]!.find.mockImplementation(() => makeCursor(characters));

    const careerPushes: string[] = [];
    db.collectionMocks["characters"]!.updateOne.mockImplementation(
      async (filter: Record<string, any>, update: Record<string, any>) => {
        const entry = update.$push?.careerHistory;
        if (entry) {
          characters.find((c) => c._id.equals(filter._id))!.careerHistory.push(entry);
          careerPushes.push(`${filter._id}:${entry.type}`);
        }
        return { modifiedCount: 1, matchedCount: 1 };
      }
    );
    db.collectionMocks["characters"]!.bulkWrite.mockImplementation(
      async (
        ops: Array<{ updateOne?: { filter: Record<string, any>; update: Record<string, any> } }>
      ) => {
        for (const op of ops) {
          if (!op.updateOne) continue;
          const { filter, update } = op.updateOne;
          const entry = update.$push?.careerHistory;
          if (entry) {
            characters.find((c) => c._id.equals(filter._id))!.careerHistory.push(entry);
            careerPushes.push(`${filter._id}:${entry.type}`);
          }
        }
        return { modifiedCount: ops.length, matchedCount: ops.length };
      }
    );

    const seats: Array<Record<string, any>> = [];
    const officials = db.collectionMocks["electedOfficials"]!;
    officials.insertOne.mockImplementation(async (doc: Record<string, any>) => {
      seats.push(doc);
      return {};
    });
    officials.deleteMany.mockImplementation(async (filter: Record<string, any>) => {
      if (filter._id) return {};
      for (let i = seats.length - 1; i >= 0; i--) {
        if (
          seats[i]!.officeType === filter.officeType &&
          seats[i]!.senateClass === filter.senateClass
        )
          seats.splice(i, 1);
      }
      return {};
    });
    officials.findOne.mockImplementation(async (filter: Record<string, any>) =>
      filter.electionId
        ? (seats.find(
            (r) => r.electionId?.equals(filter.electionId) && r.officeType === filter.officeType
          ) ?? null)
        : null
    );
    const classlessRoster = [{ _id: new ObjectId() }, { _id: new ObjectId() }];
    const retiredIds: string[] = [];
    officials.find.mockImplementation((filter: Record<string, any>, opts: { limit?: number }) =>
      makeCursor(filter.$and ? classlessRoster.slice(0, opts?.limit ?? 1) : [])
    );
    const baseDelete = officials.deleteMany.getMockImplementation()!;
    officials.deleteMany.mockImplementation(async (filter: Record<string, any>) => {
      if (filter._id?.$in) retiredIds.push(...filter._id.$in.map(String));
      return baseDelete(filter);
    });

    const run = () =>
      resolveOneGeneralElection(db as unknown as Db, election, tally, CURRENT_TURN, NOW);
    await run();
    const noticesAfterFirst = vi.mocked(createNotifications).mock.calls.flatMap((c) => c[0]).length;
    await run();

    expect(careerPushes.sort()).toEqual([`${winnerId}:elected`, `${loserId}:lost_election`].sort());
    expect(retiredIds).toHaveLength(1);
    expect(seats.filter((r) => r.senateClass === 3)).toHaveLength(1);
    expect(seats[0]!.characterId.toString()).toBe(winnerId.toString());
    expect(noticesAfterFirst).toBe(2);
    expect(vi.mocked(createNotifications).mock.calls.flatMap((c) => c[0])).toHaveLength(2);
  });
});
