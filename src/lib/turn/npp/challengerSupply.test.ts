/**
 * Unit tests for processChallengerGeneration — the direct candidate-supply
 * floor that files bench candidates into primaries that would otherwise resolve
 * uncontested (single-seat governor/senate) or EMPTY (CN one-party People's
 * Congress, #3388).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Election, NPP, PoliticalParty, StatePartyOrg } from "@/lib/db/types";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { processChallengerGeneration } from "./challengerSupply";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

// createNPP (reached through the phase's creation batch) is only hit when no
// free NPP exists in a bucket; stub it so the generate-fallback path is
// deterministic and DB-free.
vi.mock("@/lib/npp/generator", () => {
  const createNPP = vi.fn(
    async ({ state, party, countryId }: { state: string; party: string; countryId: string }) => ({
      _id: new ObjectId(),
      name: `Generated ${party}`,
      party,
      countryId,
      homeState: state,
    })
  );
  return {
    createNPP,
    openNppCreationBatch: vi.fn(() => ({ create: createNPP, close: vi.fn(async () => {}) })),
    calculateQualityBonus: vi.fn(() => 0),
  };
});

interface WorldFixture {
  currentTurn: number;
  regionMode?: "rp" | "full" | "lite";
  /** Existing floor fixtures model AI countries, including AI-only US/JP sims. */
  playerEnabled?: boolean;
  countryAccessRows?: Record<string, unknown>[];
  founding?: boolean;
  elections: Election[];
  parties: PoliticalParty[];
  freeNpps: NPP[];
  officials: { nppId: ObjectId }[];
  statePartyOrgs: StatePartyOrg[];
  activeCandidateGroups?: { _id: { e: unknown; p: string }; nppIds: unknown[]; count?: number }[];
}

function mountWorld(db: MockDb, w: WorldFixture) {
  const insertedCandidates: Record<string, unknown>[] = [];
  db.collection("countryGameStates").find = vi.fn().mockReturnValue({
    toArray: vi.fn().mockResolvedValue(
      w.countryAccessRows ??
        [...new Set(w.elections.map((e) => e.countryId ?? "US"))].map((_id) => ({
          _id,
          enabledForPlayers: w.playerEnabled ?? false,
        }))
    ),
  });

  db.collection("gameState").findOne = vi.fn().mockResolvedValue({
    currentTurn: w.currentTurn,
    preIteration: { active: w.founding === true },
    ...(w.regionMode ? { regionMode: w.regionMode } : {}),
  });

  db.collection("elections").find = vi
    .fn()
    .mockReturnValue({ toArray: vi.fn().mockResolvedValue(w.elections) });

  db.collection("politicalParties").find = vi
    .fn()
    .mockReturnValue({ toArray: vi.fn().mockResolvedValue(w.parties) });

  const ec = db.collection("electionCandidates");
  ec.aggregate = vi
    .fn()
    .mockReturnValue({ toArray: vi.fn().mockResolvedValue(w.activeCandidateGroups ?? []) });
  ec.insertOne = vi.fn().mockImplementation((doc: Record<string, unknown>) => {
    insertedCandidates.push(doc);
    return Promise.resolve({ insertedId: new ObjectId() });
  });

  db.collection("electedOfficials").find = vi
    .fn()
    .mockReturnValue({ toArray: vi.fn().mockResolvedValue(w.officials) });

  db.collection("npps").find = vi
    .fn()
    .mockReturnValue({ toArray: vi.fn().mockResolvedValue(w.freeNpps) });

  db.collection("statePartyOrg").find = vi
    .fn()
    .mockReturnValue({ toArray: vi.fn().mockResolvedValue(w.statePartyOrgs) });

  return { insertedCandidates };
}

function cnPeoplesCongress(state: string): Election {
  return {
    _id: new ObjectId(),
    electionType: "peoplesCongress",
    state,
    countryId: "CN",
    cycle: 1,
    status: "active",
    totalSeats: 400,
    primaryEndTurn: 120,
    endTurn: 144,
    startTurn: 1,
  } as unknown as Election;
}

function cnParty(sequentialId: number, regimeStatus: string): PoliticalParty {
  return {
    _id: new ObjectId(),
    sequentialId,
    countryId: "CN",
    isDefault: true,
    regimeStatus,
  } as unknown as PoliticalParty;
}

function spo(state: string, partyId: string): StatePartyOrg {
  return {
    stateId: state,
    partyId,
    hasPresence: true,
    organization: 90,
  } as unknown as StatePartyOrg;
}

function defaultParty(countryId: string, sequentialId: number): PoliticalParty {
  return {
    _id: new ObjectId(),
    sequentialId,
    countryId,
    isDefault: true,
  } as unknown as PoliticalParty;
}

describe("processChallengerGeneration — CN one-party People's Congress floor (#3388)", () => {
  let db: MockDb;

  beforeEach(async () => {
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("files ruling/approved-party floor candidates so an empty CN peoplesCongress primary resolves with candidates", async () => {
    const election = cnPeoplesCongress("DB");
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 3,
      elections: [election],
      parties: [cnParty(1, "ruling"), cnParty(2, "approved")],
      freeNpps: [], // force the generate-fallback path
      officials: [],
      statePartyOrgs: [spo("DB", "1"), spo("DB", "2")],
    });

    const filed = await processChallengerGeneration(new Date());

    // Both default CN parties (CCP + CDL) get a candidate → chamber is no longer empty.
    expect(filed).toBe(2);
    expect(insertedCandidates).toHaveLength(2);
    for (const doc of insertedCandidates) {
      expect(doc.electionId).toStrictEqual(election._id);
      expect(doc.countryId).toBe("CN");
      expect(doc.status).toBe("active");
      expect(doc.isNPP).toBe(true);
    }
    expect(new Set(insertedCandidates.map((d) => d.party))).toStrictEqual(new Set(["1", "2"]));
  });

  it("does not double-file a party that already has an active candidate in the CN peoplesCongress primary", async () => {
    const election = cnPeoplesCongress("DB");
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 3,
      elections: [election],
      parties: [cnParty(1, "ruling"), cnParty(2, "approved")],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [spo("DB", "1"), spo("DB", "2")],
      // CCP (party "1") already contesting this election.
      activeCandidateGroups: [{ _id: { e: election._id, p: "1" }, nppIds: [new ObjectId()] }],
    });

    const filed = await processChallengerGeneration(new Date());

    // Only the missing approved party (CDL, "2") gets floored.
    expect(filed).toBe(1);
    expect(insertedCandidates.map((d) => d.party)).toStrictEqual(["2"]);
  });

  it("skips a CN peoplesCongress primary whose primary window has already closed", async () => {
    const election = { ...cnPeoplesCongress("DB"), primaryEndTurn: 2 } as Election;
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 3, // past the primary window
      elections: [election],
      parties: [cnParty(1, "ruling"), cnParty(2, "approved")],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [spo("DB", "1"), spo("DB", "2")],
    });

    // The query filters primaryEndTurn > currentTurn; a mounted-but-closed
    // election is not returned by the real query, so simulate that by returning
    // no open primaries.
    db.collection("elections").find = vi
      .fn()
      .mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });

    const filed = await processChallengerGeneration(new Date());
    expect(filed).toBe(0);
    expect(insertedCandidates).toHaveLength(0);
  });
});

describe("processChallengerGeneration — founding coverage (#2072)", () => {
  let db: MockDb;

  beforeEach(async () => {
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it.each([
    ["FR", { specialPresidentRound: 2 }],
    ["RU", { specialPresidentRound: 2 }],
    ["BR", { brazilPresidentialRound: 2 }],
    ["RU", { russianPresidentialRound: { round: 2 } }],
  ])("never adds names to a %s presidential runoff %o", async (countryId, round) => {
    const { getDb } = await import("@/lib/mongodb");
    const db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 20,
      regionMode: "rp",
      elections: [
        {
          _id: new ObjectId(),
          electionType: "president",
          state: countryId,
          countryId,
          cycle: 0,
          status: "active",
          totalSeats: 1,
          startTurn: 18,
          primaryEndTurn: 18,
          endTurn: 24,
          primaryDurationHours: 0,
          ...round,
        } as unknown as Election,
      ],
      parties: [defaultParty(countryId, 1), defaultParty(countryId, 2)],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [],
    });
    expect(await processChallengerGeneration(new Date())).toBe(0);
    expect(insertedCandidates).toEqual([]);
  });

  it("files candidates in a cycle-0 presidential race", async () => {
    const election = {
      ...cnPeoplesCongress("US"),
      countryId: "US",
      state: "US",
      electionType: "president",
      cycle: 0,
    } as Election;
    const party = {
      ...cnParty(1, "ruling"),
      countryId: "US",
    } as PoliticalParty;
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 1,
      founding: true,
      elections: [election],
      parties: [party],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [],
    });

    expect(await processChallengerGeneration(new Date())).toBe(1);
    expect(db.collection("elections").find).toHaveBeenCalledWith(
      expect.objectContaining({ status: "active", cycle: 0 }),
      expect.anything()
    );
    expect(db.collection("elections").find.mock.calls[0]?.[0]).not.toHaveProperty("electionType");
    expect(insertedCandidates).toEqual([
      expect.objectContaining({ electionId: election._id, countryId: "US", party: "1" }),
    ]);
  });

  it("gives a wholly-empty founding race one fallback when org presence blocks every party", async () => {
    const election = { ...cnPeoplesCongress("DUB"), countryId: "IE", cycle: 0 } as Election;
    const party = { ...cnParty(1, "ruling"), countryId: "IE" } as PoliticalParty;
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 1,
      founding: true,
      elections: [election],
      parties: [party],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [{ ...spo("DUB", "1"), hasPresence: false } as unknown as StatePartyOrg],
    });

    expect(await processChallengerGeneration(new Date())).toBe(1);
    expect(insertedCandidates).toHaveLength(1);
  });
});

describe("processChallengerGeneration: concurrent regional chamber floor (#2098)", () => {
  let db: MockDb;

  beforeEach(async () => {
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("covers overlapping Turkish chambers after the four-member Istanbul pool is exhausted", async () => {
    const assembly = {
      ...cnPeoplesCongress("TR_IST"),
      electionType: "milletMeclisi",
      countryId: "TR",
    } as Election;
    const senate = {
      ...cnPeoplesCongress("TR_IST"),
      _id: new ObjectId(),
      electionType: "senato",
      countryId: "TR",
    } as Election;
    const exhaustedRoster = Array.from({ length: 4 }, () => new ObjectId());
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 3,
      elections: [senate, assembly],
      parties: [defaultParty("TR", 1), defaultParty("TR", 2)],
      freeNpps: [],
      officials: exhaustedRoster.map((nppId) => ({ nppId })),
      statePartyOrgs: [spo("TR_IST", "1"), spo("TR_IST", "2")],
      activeCandidateGroups: exhaustedRoster.map((nppId, index) => ({
        _id: { e: senate._id, p: String((index % 2) + 1) },
        nppIds: [nppId],
      })),
    });

    const filed = await processChallengerGeneration(new Date());

    expect(filed).toBe(2);
    expect(insertedCandidates).toHaveLength(2);
    expect(insertedCandidates.map((candidate) => candidate.electionId)).toStrictEqual([
      assembly._id,
      assembly._id,
    ]);
    expect(new Set(insertedCandidates.map((candidate) => candidate.party))).toStrictEqual(
      new Set(["1", "2"])
    );
  });

  it("supplies both major parties to an empty US House race when every local NPP is busy", async () => {
    const house = {
      ...cnPeoplesCongress("VT"),
      electionType: "house",
      countryId: "US",
    } as Election;
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 3,
      elections: [house],
      parties: [defaultParty("US", 1), defaultParty("US", 2)],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [spo("VT", "1"), spo("VT", "2")],
    });

    expect(await processChallengerGeneration(new Date())).toBe(2);
    expect(new Set(insertedCandidates.map((candidate) => candidate.party))).toStrictEqual(
      new Set(["1", "2"])
    );
  });
});

describe("processChallengerGeneration: qualification coverage (#2072)", () => {
  let db: MockDb;

  beforeEach(async () => {
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it.each([
    ["HU", "nationalAssembly", "HU_BUD"],
    ["BG", "nationalAssembly", "BG_SOF"],
    ["PL", "sejm", "PL_MAZ"],
    ["PL", "senat", "PL_MAZ"],
    ["RO", "chamberOfDeputies", "RO_BUC"],
    ["RO", "senat", "RO_BUC"],
    ["DE", "ministerPresident", "BY"],
    ["ES", "congresoDiputados", "ES_MAD"],
    ["ES", "senado", "ES_MAD"],
    ["FI", "eduskunta", "FI_HEL"],
    ["GR", "vouli", "GR_ATT"],
    ["IE", "dail", "DUB"],
    ["IE", "localCouncil", "DUB"],
    ["IE", "localCouncil", "KIL"],
    ["IE", "localCouncil", "MID"],
    ["IE", "localCouncil", "WEX"],
    ["IE", "localCouncil", "LIM"],
    ["IE", "localCouncil", "COR"],
    ["IE", "localCouncil", "GAL"],
    ["IE", "localCouncil", "DON"],
    ["JP", "sangiin", "JP_TKY"],
    ["NG", "president", "NG"],
    ["NG", "governor", "NORTH_WEST"],
    ["NG", "senate", "NORTH_WEST"],
    ["NG", "regionalCouncil", "NORTH_WEST"],
  ])(
    "files a candidate into an empty active %s %s contest in %s",
    async (countryId, electionType, state) => {
      const election = {
        ...cnPeoplesCongress(state),
        countryId,
        electionType,
      } as Election;
      const { insertedCandidates } = mountWorld(db, {
        currentTurn: 3,
        elections: [election],
        parties: [defaultParty(countryId, 1)],
        freeNpps: [],
        officials: [],
        statePartyOrgs: [spo(state, "1")],
      });
      db.collection("elections").find = vi
        .fn()
        .mockImplementation((filter: Record<string, unknown>) => {
          const coveredTypes = (filter.electionType as { $in?: string[] } | undefined)?.$in;
          return {
            toArray: vi
              .fn()
              .mockResolvedValue(coveredTypes?.includes(electionType) ? [election] : []),
          };
        });

      expect(await processChallengerGeneration(new Date())).toBe(1);
      expect(insertedCandidates).toEqual([
        expect.objectContaining({ electionId: election._id, countryId, party: "1" }),
      ]);
    }
  );
});

describe("custom-party challenger supply", () => {
  it("fields a matured custom party with presence without recreating a default roster", async () => {
    const db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const fixture: WorldFixture = {
      currentTurn: 100,
      elections: [{ ...cnPeoplesCongress("CA"), countryId: "US", electionType: "senate" }],
      parties: [
        { sequentialId: 7, countryId: "US", isDefault: false, createdTurn: 40 } as PoliticalParty,
      ],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [{ ...spo("CA", "7"), countryId: "US" }],
    };
    const { insertedCandidates } = mountWorld(db, fixture);
    expect(await processChallengerGeneration(new Date())).toBe(1);
    expect(insertedCandidates.map((c) => c.party)).toEqual(["7"]);
  });
  it("requires both maturity and genuine local presence for custom parties", async () => {
    for (const [createdTurn, hasPresence] of [
      [90, true],
      [40, false],
    ] as const) {
      const db = createMockDb();
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
      mountWorld(db, {
        currentTurn: 100,
        elections: [{ ...cnPeoplesCongress("CA"), countryId: "US", electionType: "senate" }],
        parties: [
          { sequentialId: 7, countryId: "US", isDefault: false, createdTurn } as PoliticalParty,
        ],
        freeNpps: [],
        officials: [],
        statePartyOrgs: [{ ...spo("CA", "7"), countryId: "US", hasPresence }],
      });
      expect(await processChallengerGeneration(new Date())).toBe(0);
    }
  });
});

describe("player-country challenger supply safeguards", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  function fixture(countryId = "US", state = "CA"): WorldFixture {
    return {
      currentTurn: 21,
      founding: true,
      playerEnabled: true,
      elections: [
        { ...cnPeoplesCongress(state), countryId, electionType: "senate", cycle: 0 } as Election,
      ],
      parties: [
        {
          ...defaultParty(countryId, 7),
          isDefault: false,
          nppElectionMatureAtTurn: 20,
        },
      ],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [{ ...spo(state, "7"), countryId } as StatePartyOrg],
    };
  }

  it.each([true, false])(
    "never generates free NPPs for matured custom parties (founding=%s)",
    async (founding) => {
      const { insertedCandidates } = mountWorld(db, { ...fixture(), founding });
      expect(await processChallengerGeneration(new Date())).toBe(0);
      expect(insertedCandidates).toHaveLength(0);
      const { createNPP } = await import("@/lib/npp/generator");
      expect(createNPP).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["US", "CA"],
    ["UK", "SCO"],
    ["JP", "KAN"],
    ["CN", "DB"],
  ])("honors player access in %s, including runtime overrides", async (country, state) => {
    mountWorld(db, fixture(country, state));
    expect(await processChallengerGeneration(new Date())).toBe(0);
    const { createNPP } = await import("@/lib/npp/generator");
    expect(createNPP).not.toHaveBeenCalled();
    expect(db.collection("countryGameStates").find).toHaveBeenCalledTimes(1);
  });

  it("cannot bypass the guard through the empty-race default-party founding fallback", async () => {
    const world = fixture();
    world.parties = [defaultParty("US", 7)];
    world.statePartyOrgs = [{ ...spo("CA", "7"), countryId: "US", hasPresence: false }];
    mountWorld(db, world);
    expect(await processChallengerGeneration(new Date())).toBe(0);
    const { createNPP } = await import("@/lib/npp/generator");
    expect(createNPP).not.toHaveBeenCalled();
  });

  it("reuses an existing free regional NPP without generating a replacement", async () => {
    const world = fixture();
    const npp = {
      _id: new ObjectId(),
      name: "Existing NPP",
      countryId: "US",
      party: "7",
      homeState: "CA",
    } as NPP;
    world.freeNpps = [npp];
    // A second uncovered race must not generate a replacement for the used NPP.
    world.elections.push({ ...world.elections[0], _id: new ObjectId() });
    const { insertedCandidates } = mountWorld(db, world);
    expect(await processChallengerGeneration(new Date())).toBe(1);
    expect(insertedCandidates[0].nppId).toEqual(npp._id);
    const { createNPP } = await import("@/lib/npp/generator");
    expect(createNPP).not.toHaveBeenCalled();
  });

  it("does not reuse an NPP in a player presidential race", async () => {
    const world = fixture("US", "US");
    world.elections[0].electionType = "president";
    world.freeNpps = [
      {
        _id: new ObjectId(),
        name: "Existing NPP",
        countryId: "US",
        party: "7",
        homeState: "US",
      } as NPP,
    ];
    mountWorld(db, world);
    expect(await processChallengerGeneration(new Date())).toBe(0);
  });

  it.each([{ absentInEra: true }, { dissolvedTurn: 20 }])(
    "does not populate removed countries: %j",
    async (excluded) => {
      const world = fixture();
      world.countryAccessRows = [{ _id: "US", enabledForPlayers: false, ...excluded }];
      mountWorld(db, world);
      expect(await processChallengerGeneration(new Date())).toBe(0);
      const { createNPP } = await import("@/lib/npp/generator");
      expect(createNPP).not.toHaveBeenCalled();
    }
  );

  it("uses static player-enabled defaults when the runtime override is absent", async () => {
    mountWorld(db, { ...fixture(), countryAccessRows: [] });
    expect(await processChallengerGeneration(new Date())).toBe(0);
  });
});

describe("getChallengerSupplyPolicy for the special presidential election", () => {
  it("keeps a player country's special presidential election for players", async () => {
    const { getChallengerSupplyPolicy } = await import("./rules/challengerSupply");
    const players = { registered: true, enabledForPlayers: true };
    expect(getChallengerSupplyPolicy(players, "special_president")).toEqual({
      canReuse: false,
      canGenerate: false,
    });
    expect(getChallengerSupplyPolicy(players, "president").canReuse).toBe(false);
    expect(getChallengerSupplyPolicy(players, "special_governor").canReuse).toBe(true);
  });

  it("still supplies challengers in a country without players", async () => {
    const { getChallengerSupplyPolicy } = await import("./rules/challengerSupply");
    expect(
      getChallengerSupplyPolicy({ registered: true, enabledForPlayers: false }, "special_president")
    ).toEqual({ canReuse: true, canGenerate: true });
  });
});

describe("processChallengerGeneration RP general-only supply", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  function countByParty(docs: Record<string, unknown>[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const d of docs) {
      const p = String(d.party);
      out[p] = (out[p] ?? 0) + 1;
    }
    return out;
  }

  it("queries open general-only races and projects primaryDurationHours and totalSeats", async () => {
    mountWorld(db, {
      currentTurn: 10,
      regionMode: "rp",
      elections: [],
      parties: [],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [],
    });

    await processChallengerGeneration(new Date());

    const [filter, options] = db.collection("elections").find.mock.calls[0] ?? [];
    expect(filter.$or).toEqual(
      expect.arrayContaining([{ primaryDurationHours: 0, endTurn: { $gt: 10 } }])
    );
    expect(options?.projection).toMatchObject({
      primaryDurationHours: 1,
      totalSeats: 1,
    });
  });

  it("spawns 3 NPPs for large parties and 2 for small parties in multi-seat (>20) general-only RP chambers", async () => {
    const chamber = {
      _id: new ObjectId(),
      electionType: "nationalAssembly",
      state: "HU_BUD",
      countryId: "HU",
      cycle: 1,
      status: "active",
      totalSeats: 30,
      primaryDurationHours: 0,
      primaryEndTurn: 1,
      endTurn: 24,
      startTurn: 1,
    } as unknown as Election;
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 5,
      regionMode: "rp",
      elections: [chamber],
      parties: [
        defaultParty("HU", 1),
        defaultParty("HU", 2),
        defaultParty("HU", 3),
        {
          ...defaultParty("HU", 4),
          isDefault: false,
          tier: "major",
          nppElectionMatureAtTurn: 0,
        } as PoliticalParty,
      ],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [
        { ...spo("HU_BUD", "1"), countryId: "HU" },
        { ...spo("HU_BUD", "2"), countryId: "HU" },
        { ...spo("HU_BUD", "3"), countryId: "HU" },
        { ...spo("HU_BUD", "4"), countryId: "HU" },
      ],
    });

    const filed = await processChallengerGeneration(new Date());

    expect(filed).toBe(11);
    expect(countByParty(insertedCandidates)).toEqual({
      "1": 3,
      "2": 3,
      "3": 2,
      "4": 3,
    });
  });

  it("spawns 3 for large and 1 for small parties in smaller multi-seat (2..20) chambers, and 2/1 in single-seat races", async () => {
    const smallChamber = {
      _id: new ObjectId(),
      electionType: "house",
      state: "VT",
      countryId: "US",
      cycle: 1,
      status: "active",
      totalSeats: 10,
      primaryDurationHours: 0,
      primaryEndTurn: 1,
      endTurn: 24,
      startTurn: 1,
    } as unknown as Election;
    const president = {
      _id: new ObjectId(),
      electionType: "president",
      state: "US",
      countryId: "US",
      cycle: 1,
      status: "active",
      totalSeats: 1,
      primaryDurationHours: 0,
      primaryEndTurn: 1,
      endTurn: 24,
      startTurn: 1,
    } as unknown as Election;
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 5,
      regionMode: "rp",
      elections: [smallChamber, president],
      parties: [defaultParty("US", 1), defaultParty("US", 2), defaultParty("US", 3)],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [spo("VT", "1"), spo("VT", "2"), spo("VT", "3")],
      activeCandidateGroups: [{ _id: { e: president._id, p: "1" }, nppIds: [null], count: 1 }],
    });

    const filed = await processChallengerGeneration(new Date());

    const chamberDocs = insertedCandidates.filter((d) => d.electionId === smallChamber._id);
    const presDocs = insertedCandidates.filter((d) => d.electionId === president._id);
    expect(countByParty(chamberDocs)).toEqual({ "1": 3, "2": 3, "3": 1 });
    // Party 1 already has 1 active candidate in the presidential race, so it only adds 1 more.
    expect(countByParty(presDocs)).toEqual({ "1": 1, "2": 2, "3": 1 });
    expect(filed).toBe(11);
  });

  it("reuses free regional NPPs for nationwide presidential races in RP mode", async () => {
    const ukrPres = {
      _id: new ObjectId(),
      electionType: "president",
      state: "UKR",
      countryId: "UKR",
      cycle: 0,
      status: "active",
      totalSeats: 1,
      primaryDurationHours: 0,
      primaryEndTurn: 1,
      endTurn: 13,
      startTurn: 1,
    } as unknown as Election;
    const free1 = {
      _id: new ObjectId(),
      name: "Olena Koval",
      party: "1",
      countryId: "UKR",
      homeState: "UKR_ALL",
      retiredAt: null,
      isTechnocrat: false,
    };
    const free2 = {
      _id: new ObjectId(),
      name: "Andriy Bondar",
      party: "2",
      countryId: "UKR",
      homeState: "UKR_ALL",
      retiredAt: null,
      isTechnocrat: false,
    };
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 1,
      regionMode: "rp",
      elections: [ukrPres],
      parties: [defaultParty("UKR", 1), defaultParty("UKR", 2)],
      freeNpps: [free1 as never, free2 as never],
      officials: [],
      statePartyOrgs: [
        { ...spo("UKR_ALL", "1"), countryId: "UKR" },
        { ...spo("UKR_ALL", "2"), countryId: "UKR" },
      ],
    });

    const filed = await processChallengerGeneration(new Date());

    // Two large parties in a single-seat RP race target 2 candidates each (4 total),
    // and both free UKR_ALL NPPs must be reused in the UKR-wide presidential contest.
    expect(filed).toBe(4);
    const names = insertedCandidates.map((d) => d.characterName);
    expect(names).toContain("Andriy Bondar");
    expect(names).toContain("Olena Koval");
  });

  it("keeps the 1-per-party floor when regionMode is not rp", async () => {
    const chamber = {
      _id: new ObjectId(),
      electionType: "nationalAssembly",
      state: "HU_BUD",
      countryId: "HU",
      cycle: 1,
      status: "active",
      totalSeats: 30,
      primaryDurationHours: 0,
      primaryEndTurn: 1,
      endTurn: 24,
      startTurn: 1,
    } as unknown as Election;
    const { insertedCandidates } = mountWorld(db, {
      currentTurn: 5,
      regionMode: "full",
      elections: [chamber],
      parties: [defaultParty("HU", 1), defaultParty("HU", 2), defaultParty("HU", 3)],
      freeNpps: [],
      officials: [],
      statePartyOrgs: [spo("HU_BUD", "1"), spo("HU_BUD", "2"), spo("HU_BUD", "3")],
    });

    const filed = await processChallengerGeneration(new Date());

    expect(filed).toBe(2);
    expect(countByParty(insertedCandidates)).toEqual({ "1": 1, "2": 1 });
  });
});
