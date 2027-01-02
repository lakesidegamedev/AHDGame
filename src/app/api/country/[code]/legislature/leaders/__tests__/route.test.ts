import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

describe("GET /api/country/[code]/legislature/leaders (UK)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const ukParams = {
    params: Promise.resolve({ code: "uk" }),
  };

  it("returns PM, Opposition Leader, and Speaker when present", async () => {
    const pmId = new ObjectId();
    const oppositionId = new ObjectId();

    const mockPM = {
      _id: pmId,
      name: "Keir Starmer",
      party: "1",
      currentOffice: {
        type: "primeMinister",
      },
      updatedAt: new Date("2024-07-05"),
    };

    const mockOppositionLeader = {
      _id: oppositionId,
      name: "Rishi Sunak",
      party: "2",
      currentOffice: {
        type: "commons",
        state: "Richmond",
      },
      updatedAt: new Date("2024-07-10"),
    };

    const mockGovDoc = {
      _id: "UK",
      countryId: "UK",
      cycle: 1,
      status: "formed",
      governingPartyId: "1",
      seatsByParty: {
        "1": 411,
        "2": 121,
        "3": 72,
        "4": 9,
      },
      totalSeats: 650,
      createdAt: new Date("2024-07-01"),
      updatedAt: new Date("2024-07-05"),
    };

    const mockParties = [
      {
        _id: "uk_labour_id",
        sequentialId: 1,
        countryId: "UK",
        name: "Labour Party",
        chairId: null,
      },
      {
        _id: "uk_conservative_id",
        sequentialId: 2,
        countryId: "UK",
        name: "Conservative Party",
        chairId: oppositionId,
      },
      {
        _id: "uk_libdem_id",
        sequentialId: 3,
        countryId: "UK",
        name: "Liberal Democrats",
        chairId: null,
      },
    ];

    const { getDb } = await import("@/lib/mongodb");
    const mockDb = {
      collection: vi.fn((name: string) => {
        if (name === "characters") {
          return {
            findOne: vi.fn().mockImplementation((query: any) => {
              if (query["currentOffice.type"] === "primeMinister") {
                return Promise.resolve(mockPM);
              }
              if (query._id) {
                const queryId = query._id.toString();
                if (queryId === oppositionId.toString()) {
                  return Promise.resolve(mockOppositionLeader);
                }
              }
              return Promise.resolve(null);
            }),
          };
        }
        if (name === "parliamentaryGovernments") {
          return {
            findOne: vi.fn().mockResolvedValue(mockGovDoc),
          };
        }
        if (name === "governmentFormations") {
          return {
            findOne: vi.fn().mockResolvedValue(null),
          };
        }
        if (name === "politicalParties") {
          return {
            findOne: vi.fn().mockImplementation((query: any) => {
              if (typeof query.sequentialId === "number") {
                return Promise.resolve(
                  mockParties.find(
                    (p) =>
                      p.sequentialId === query.sequentialId &&
                      (!query.countryId || p.countryId === query.countryId)
                  ) ?? null
                );
              }
              return Promise.resolve(null);
            }),
            find: vi.fn().mockImplementation((query: any) => {
              if (query.sequentialId?.$in) {
                const requested = query.sequentialId.$in as number[];
                const filtered = mockParties.filter((p) => requested.includes(p.sequentialId));
                return {
                  toArray: vi.fn().mockResolvedValue(filtered),
                };
              }
              return {
                toArray: vi.fn().mockResolvedValue(mockParties),
              };
            }),
          };
        }
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({
            toArray: vi.fn().mockResolvedValue([]),
          }),
        };
      }),
    };
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Db);

    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(
      new Request("http://localhost/api/country/uk/legislature/leaders"),
      ukParams
    );
    expect(response.status).toBe(200);

    const data = await response.json();

    // Prime Minister
    expect(data).toHaveProperty("primeMinister");
    expect(data.primeMinister).toHaveProperty("characterId", pmId.toString());
    expect(data.primeMinister).toHaveProperty("characterName", "Keir Starmer");
    expect(data.primeMinister).toHaveProperty("party", "Labour Party");
    expect(data.primeMinister).toHaveProperty("since");

    // Opposition Leader
    expect(data).toHaveProperty("oppositionLeader");
    expect(data.oppositionLeader).toHaveProperty("characterId", oppositionId.toString());
    expect(data.oppositionLeader).toHaveProperty("characterName", "Rishi Sunak");
    expect(data.oppositionLeader).toHaveProperty("party", "Conservative Party");
    expect(data.oppositionLeader).toHaveProperty("since");

    // Speaker (not implemented yet)
    expect(data).toHaveProperty("speaker");
    expect(data.speaker).toBeNull();
  });

  it("prefers the canonical formation when a stale character office disagrees", async () => {
    const canonicalId = new ObjectId();
    const staleId = new ObjectId();
    const canonicalPM = {
      _id: canonicalId,
      name: "Canonical Premier",
      party: "1",
      currentOffice: { type: "premier" },
      updatedAt: new Date("2026-01-01"),
    };
    const stalePM = {
      _id: staleId,
      name: "Stale Projection",
      party: "1",
      currentOffice: { type: "premier" },
      updatedAt: new Date("2026-01-01"),
    };

    const { getDb } = await import("@/lib/mongodb");
    const mockDb = {
      collection: vi.fn((name: string) => {
        if (name === "characters") {
          return {
            findOne: vi.fn().mockImplementation((query: any) => {
              if (query["currentOffice.type"] === "premier") return Promise.resolve(stalePM);
              if (query._id?.toString() === canonicalId.toString())
                return Promise.resolve(canonicalPM);
              return Promise.resolve(null);
            }),
          };
        }
        if (name === "governmentFormations") {
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: "CN",
              countryId: "CN",
              status: "formed",
              pmCharacterId: canonicalId,
              pmName: "Canonical Premier",
              governingPartyId: "1",
              coalitionPartyIds: [],
              seatsByParty: {},
            }),
          };
        }
        if (name === "parliamentaryGovernments") {
          return { findOne: vi.fn().mockResolvedValue(null) };
        }
        if (name === "politicalParties") {
          return {
            findOne: vi.fn().mockResolvedValue(null),
            find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
          };
        }
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
        };
      }),
    };
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Db);

    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(new Request("http://localhost/api/country/cn/legislature/leaders"), {
      params: Promise.resolve({ code: "cn" }),
    });

    expect(response.status).toBe(200);
    expect((await response.json()).primeMinister).toMatchObject({
      characterId: canonicalId.toString(),
      characterName: "Canonical Premier",
    });
  });

  it("preserves a canonical parliamentary vacancy over legacy projections", async () => {
    const staleId = new ObjectId();
    const stalePM = {
      _id: staleId,
      name: "Stale Projection",
      party: "1",
      currentOffice: { type: "premier" },
      updatedAt: new Date("2026-01-01"),
    };

    const { getDb } = await import("@/lib/mongodb");
    const mockDb = {
      collection: vi.fn((name: string) => {
        if (name === "characters") {
          return {
            findOne: vi.fn().mockResolvedValue(stalePM),
          };
        }
        if (name === "governmentFormations") {
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: "CN",
              countryId: "CN",
              status: "pending",
              pmCharacterId: null,
              governingPartyId: null,
              seatsByParty: {},
            }),
          };
        }
        if (name === "parliamentaryGovernments") {
          return {
            findOne: vi.fn().mockResolvedValue({ pmCharacterId: staleId, seatsByParty: {} }),
          };
        }
        if (name === "politicalParties") {
          return {
            findOne: vi.fn().mockResolvedValue(null),
            find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
          };
        }
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
        };
      }),
    };
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Db);

    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(new Request("http://localhost/api/country/cn/legislature/leaders"), {
      params: Promise.resolve({ code: "cn" }),
    });

    expect(response.status).toBe(200);
    expect((await response.json()).primeMinister).toBeNull();
  });

  it("resolves PM and Opposition Leader from governmentFormations when parliamentaryGovernments is empty (post-election)", async () => {
    // Regression: after a UK Commons general election, parliamentaryGovernments is cleared
    // but governmentFormations remains canonical. Legislature leaders must not fall through
    // to "Vacant" in that state while the Executive page correctly resolves both.
    const pmId = new ObjectId();
    const oppositionId = new ObjectId();

    const mockPM = {
      _id: pmId,
      name: "Cassius MacInnis",
      party: "8",
      // PMs sit as MPs, so currentOffice.type is "commons", not "primeMinister".
      currentOffice: { type: "commons", state: "SEE", seatsHeld: 8 },
      updatedAt: new Date("2026-04-20"),
    };

    const mockOppositionLeader = {
      _id: oppositionId,
      name: "Kevin Piastri",
      party: "2",
      currentOffice: { type: "commons", state: "LON" },
      updatedAt: new Date("2026-04-20"),
    };

    const mockGovFormation = {
      _id: "UK",
      countryId: "UK",
      status: "formed",
      governingPartyId: "8",
      coalitionPartyIds: [],
      coalitionId: null,
      pmCharacterId: pmId,
      pmName: "Cassius MacInnis",
      seatsByParty: { "1": 168, "2": 132, "8": 81 },
      totalSeats: 650,
    };

    const mockParties = [
      { _id: "uk_labour", sequentialId: 1, countryId: "UK", name: "Labour Party", chairId: null },
      {
        _id: "uk_conservative",
        sequentialId: 2,
        countryId: "UK",
        name: "Conservative Party",
        chairId: oppositionId,
      },
      {
        _id: "uk_dup",
        sequentialId: 8,
        countryId: "UK",
        name: "Democratic Unionist Party",
        chairId: pmId,
      },
    ];

    const { getDb } = await import("@/lib/mongodb");
    const mockDb = {
      collection: vi.fn((name: string) => {
        if (name === "characters") {
          return {
            findOne: vi.fn().mockImplementation((query: any) => {
              // First pass: currentOffice.type = primeMinister → nothing matches (PM sits as MP)
              if (query["currentOffice.type"] === "primeMinister") {
                return Promise.resolve(null);
              }
              if (query._id) {
                const queryId = query._id.toString();
                if (queryId === pmId.toString()) return Promise.resolve(mockPM);
                if (queryId === oppositionId.toString())
                  return Promise.resolve(mockOppositionLeader);
              }
              return Promise.resolve(null);
            }),
          };
        }
        if (name === "parliamentaryGovernments") {
          return {
            findOne: vi.fn().mockResolvedValue(null),
          };
        }
        if (name === "governmentFormations") {
          return {
            findOne: vi.fn().mockResolvedValue(mockGovFormation),
          };
        }
        if (name === "politicalParties") {
          return {
            findOne: vi.fn().mockImplementation((query: any) => {
              if (typeof query.sequentialId === "number") {
                return Promise.resolve(
                  mockParties.find(
                    (p) =>
                      p.sequentialId === query.sequentialId &&
                      (!query.countryId || p.countryId === query.countryId)
                  ) ?? null
                );
              }
              return Promise.resolve(null);
            }),
            find: vi.fn().mockImplementation((query: any) => {
              if (query.sequentialId?.$in) {
                const requested = query.sequentialId.$in as number[];
                const filtered = mockParties.filter(
                  (p) =>
                    requested.includes(p.sequentialId) &&
                    (!query.countryId || p.countryId === query.countryId)
                );
                return { toArray: vi.fn().mockResolvedValue(filtered) };
              }
              return { toArray: vi.fn().mockResolvedValue(mockParties) };
            }),
          };
        }
        if (name === "coalitions") {
          return {
            find: vi.fn().mockReturnValue({
              toArray: vi.fn().mockResolvedValue([]),
            }),
          };
        }
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({
            toArray: vi.fn().mockResolvedValue([]),
          }),
        };
      }),
    };
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Db);

    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(
      new Request("http://localhost/api/country/uk/legislature/leaders"),
      ukParams
    );
    expect(response.status).toBe(200);
    const data = await response.json();

    expect(data.primeMinister).toMatchObject({
      characterId: pmId.toString(),
      characterName: "Cassius MacInnis",
      party: "Democratic Unionist Party",
    });
    // Labour (seq 1) has 168 seats but chairId: null, so the largest opposition
    // party with a resolvable chair is Conservative (132 seats, chair = oppositionId).
    expect(data.oppositionLeader).toMatchObject({
      characterId: oppositionId.toString(),
      characterName: "Kevin Piastri",
      party: "Conservative Party",
    });
  });

  it("picks a larger opposition coalition over a single party when its combined seat total dominates", async () => {
    // Regression: matches ParliamentaryExecutiveHub behaviour. Labour (168) has a chair and
    // would win the single-party comparison, but a non-governing coalition of Conservative +
    // Reform + Concerned Craiglang Pensioners (132 + 80 + 45 = 257) outranks it.
    const labourChairId = new ObjectId();
    const coalitionChairId = new ObjectId();
    const pmId = new ObjectId();

    const mockPM = {
      _id: pmId,
      name: "Cassius MacInnis",
      party: "8",
      currentOffice: { type: "commons", state: "SEE" },
      updatedAt: new Date("2026-04-20"),
    };
    const mockCoalitionChair = {
      _id: coalitionChairId,
      name: "Kevin Piastri",
      party: "2",
      currentOffice: { type: "commons", state: "LON" },
      updatedAt: new Date("2026-04-20"),
    };

    const mockGovFormation = {
      _id: "UK",
      countryId: "UK",
      status: "formed",
      governingPartyId: "8",
      coalitionPartyIds: ["8"],
      coalitionId: null,
      pmCharacterId: pmId,
      pmName: "Cassius MacInnis",
      seatsByParty: { "1": 168, "2": 132, "7": 80, "8": 81, "14": 45 },
      totalSeats: 650,
    };

    const mockParties = [
      {
        _id: "uk_labour",
        sequentialId: 1,
        countryId: "UK",
        name: "Labour Party",
        chairId: labourChairId,
      },
      {
        _id: "uk_conservative",
        sequentialId: 2,
        countryId: "UK",
        name: "Conservative Party",
        chairId: coalitionChairId,
      },
      {
        _id: "uk_reform",
        sequentialId: 7,
        countryId: "UK",
        name: "Reform UK",
        chairId: new ObjectId(),
      },
      { _id: "uk_dup", sequentialId: 8, countryId: "UK", name: "DUP", chairId: pmId },
      {
        _id: "uk_ccp",
        sequentialId: 14,
        countryId: "UK",
        name: "Concerned Craiglang Pensioners",
        chairId: new ObjectId(),
      },
    ];

    const mockCoalition = {
      _id: "coalition_opp",
      sequentialId: 1,
      countryId: "UK",
      chairCharacterId: coalitionChairId,
      members: [
        { partyId: new ObjectId(), partySequentialId: 2 },
        { partyId: new ObjectId(), partySequentialId: 7 },
        { partyId: new ObjectId(), partySequentialId: 14 },
      ],
    };

    const { getDb } = await import("@/lib/mongodb");
    const mockDb = {
      collection: vi.fn((name: string) => {
        if (name === "characters") {
          return {
            findOne: vi.fn().mockImplementation((query: any) => {
              if (query["currentOffice.type"] === "primeMinister") return Promise.resolve(null);
              if (query._id) {
                const id = query._id.toString();
                if (id === pmId.toString()) return Promise.resolve(mockPM);
                if (id === coalitionChairId.toString()) return Promise.resolve(mockCoalitionChair);
              }
              return Promise.resolve(null);
            }),
          };
        }
        if (name === "parliamentaryGovernments") {
          return { findOne: vi.fn().mockResolvedValue(null) };
        }
        if (name === "governmentFormations") {
          return { findOne: vi.fn().mockResolvedValue(mockGovFormation) };
        }
        if (name === "politicalParties") {
          return {
            findOne: vi.fn().mockResolvedValue(null),
            find: vi.fn().mockImplementation((query: any) => {
              if (query.sequentialId?.$in) {
                const requested = query.sequentialId.$in as number[];
                return {
                  toArray: vi
                    .fn()
                    .mockResolvedValue(
                      mockParties.filter((p) => requested.includes(p.sequentialId))
                    ),
                };
              }
              return { toArray: vi.fn().mockResolvedValue(mockParties) };
            }),
          };
        }
        if (name === "coalitions") {
          return {
            find: vi.fn().mockReturnValue({
              toArray: vi.fn().mockResolvedValue([mockCoalition]),
            }),
          };
        }
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
        };
      }),
    };
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Db);

    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(
      new Request("http://localhost/api/country/uk/legislature/leaders"),
      ukParams
    );
    const data = await response.json();

    expect(data.oppositionLeader).toMatchObject({
      characterId: coalitionChairId.toString(),
      characterName: "Kevin Piastri",
      // party comes from the largest member of the winning coalition
      party: "Conservative Party",
    });
  });

  it("excludes the plurality party from Opposition Leader when no government has formed (DE pending)", async () => {
    // Regression (Germany, no coalition yet): governmentFormations is "pending" with
    // governingPartyId null, so resolveGoverningPartyIdsFromDocuments returns an empty
    // set. The UI header treats the largest party by seats (CDU, 268) as the Majority
    // Party, so the Opposition Leader must be the chair of the *second* largest party
    // (SPD, 239) — not the chair of the plurality winner.
    const cduChairId = new ObjectId(); // Helmut Kohl — must NOT be opposition leader
    const spdChairId = new ObjectId(); // Wolfgang Clement — expected opposition leader

    const mockCduChair = {
      _id: cduChairId,
      name: "Helmut Kohl",
      party: "2",
      currentOffice: { type: "bundestag", state: "BY" },
      updatedAt: new Date("2026-05-01"),
    };
    const mockSpdChair = {
      _id: spdChairId,
      name: "Wolfgang Clement",
      party: "1",
      currentOffice: { type: "bundestag", state: "NW" },
      updatedAt: new Date("2026-05-01"),
    };

    const mockGovFormation = {
      _id: "DE",
      countryId: "DE",
      status: "pending",
      governingPartyId: null,
      coalitionPartyIds: null,
      coalitionId: null,
      pmCharacterId: null,
      pmName: null,
      seatsByParty: { "1": 239, "2": 268, "5": 79 },
      totalSeats: 630,
    };

    const mockParties = [
      {
        _id: "de_spd",
        sequentialId: 1,
        countryId: "DE",
        name: "Sozialdemokratische Partei Deutschlands",
        chairId: spdChairId,
      },
      {
        _id: "de_cdu",
        sequentialId: 2,
        countryId: "DE",
        name: "Christlich Demokratische Union",
        chairId: cduChairId,
      },
      {
        _id: "de_fdp",
        sequentialId: 5,
        countryId: "DE",
        name: "Freie Demokratische Partei",
        chairId: new ObjectId(),
      },
    ];

    const { getDb } = await import("@/lib/mongodb");
    const mockDb = {
      collection: vi.fn((name: string) => {
        if (name === "characters") {
          return {
            findOne: vi.fn().mockImplementation((query: any) => {
              // No seated head of government — chancellor office is vacant.
              if (query["currentOffice.type"]) return Promise.resolve(null);
              if (query._id) {
                const id = query._id.toString();
                if (id === cduChairId.toString()) return Promise.resolve(mockCduChair);
                if (id === spdChairId.toString()) return Promise.resolve(mockSpdChair);
              }
              return Promise.resolve(null);
            }),
          };
        }
        if (name === "parliamentaryGovernments") {
          return { findOne: vi.fn().mockResolvedValue(null) };
        }
        if (name === "governmentFormations") {
          return { findOne: vi.fn().mockResolvedValue(mockGovFormation) };
        }
        if (name === "politicalParties") {
          return {
            findOne: vi.fn().mockResolvedValue(null),
            find: vi.fn().mockImplementation((query: any) => {
              if (query.sequentialId?.$in) {
                const requested = query.sequentialId.$in as number[];
                return {
                  toArray: vi
                    .fn()
                    .mockResolvedValue(
                      mockParties.filter((p) => requested.includes(p.sequentialId))
                    ),
                };
              }
              return { toArray: vi.fn().mockResolvedValue(mockParties) };
            }),
          };
        }
        if (name === "coalitions") {
          return { find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }) };
        }
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
        };
      }),
    };
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Db);

    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(new Request("http://localhost/api/country/de/legislature/leaders"), {
      params: Promise.resolve({ code: "de" }),
    });
    expect(response.status).toBe(200);
    const data = await response.json();

    expect(data.primeMinister).toBeNull();
    expect(data.oppositionLeader).toMatchObject({
      characterId: spdChairId.toString(),
      characterName: "Wolfgang Clement",
      party: "Sozialdemokratische Partei Deutschlands",
    });
  });

  it("returns null for all positions when vacant", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const mockDb = {
      collection: vi.fn((name: string) => {
        if (name === "parliamentaryGovernments") {
          return {
            findOne: vi.fn().mockResolvedValue(null),
          };
        }
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({
            toArray: vi.fn().mockResolvedValue([]),
          }),
        };
      }),
    };
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Db);

    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(
      new Request("http://localhost/api/country/uk/legislature/leaders"),
      ukParams
    );
    const data = await response.json();

    expect(data.primeMinister).toBeNull();
    expect(data.oppositionLeader).toBeNull();
    expect(data.speaker).toBeNull();
  });
});

describe("Canadian NPC leadership", () => {
  it("returns explicit NPC identities without pretending they are player profiles", async () => {
    const { createInMemoryDb } = await import("@/lib/test-utils/inMemoryDb");
    const mem = createInMemoryDb();
    const pm = new ObjectId(),
      opp = new ObjectId();
    mem.seed("governmentFormations", [
      {
        _id: "CA",
        countryId: "CA",
        status: "formed",
        pmCharacterId: null,
        pmNppId: pm,
        governingPartyId: "1",
        seatsByParty: { "1": 169, "2": 144 },
      },
    ]);
    mem.seed("npps", [
      { _id: pm, countryId: "CA", name: "Canadian PM", party: "1", retiredAt: null },
      { _id: opp, countryId: "CA", name: "Canadian Opposition", party: "2", retiredAt: null },
    ]);
    mem.seed("politicalParties", [
      { _id: new ObjectId(), countryId: "CA", sequentialId: 1, name: "Government" },
      { _id: new ObjectId(), countryId: "CA", sequentialId: 2, name: "Opposition" },
    ]);
    mem.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId: "CA",
        officeType: "caCommons",
        isNPP: true,
        nppId: opp,
        party: "2",
        seatsHeld: 144,
      },
    ]);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(mem as unknown as Db);
    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(new Request("http://localhost/api/country/ca/legislature/leaders"), {
      params: Promise.resolve({ code: "ca" }),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.primeMinister).toMatchObject({
      characterId: null,
      nppId: pm.toString(),
      isNPP: true,
      characterName: "Canadian PM",
      party: "Government",
    });
    expect(body.oppositionLeader).toMatchObject({
      characterId: null,
      nppId: opp.toString(),
      isNPP: true,
      characterName: "Canadian Opposition",
      party: "Opposition",
    });
  });
});

describe("GET /api/country/[code]/legislature/leaders (reformed-presidential CA)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports the seated President as head of government and reads the opposition against the President's party", async () => {
    const presidentId = new ObjectId();
    const oppositionId = new ObjectId();
    const presidentChar = {
      _id: presidentId,
      name: "Grace Santos",
      party: "5",
      sequentialId: 20481,
      currentOffice: { type: "president" },
      updatedAt: new Date("2048-01-20"),
    };
    const oppositionChar = {
      _id: oppositionId,
      name: "Thomas Bell",
      party: "2",
      sequentialId: 20482,
      currentOffice: { type: "commons", state: "ON" },
      updatedAt: new Date("2048-02-01"),
    };
    const parties = [
      {
        _id: "party-5",
        sequentialId: 5,
        countryId: "CA",
        name: "National Unity",
        chairId: presidentId,
        viceChairId: null,
      },
      {
        _id: "party-2",
        sequentialId: 2,
        countryId: "CA",
        name: "Reform Conservatives",
        chairId: oppositionId,
        viceChairId: null,
      },
    ];

    const { getDb } = await import("@/lib/mongodb");
    const mockDb = {
      collection: vi.fn((name: string) => {
        if (name === "countryState") {
          return {
            findOne: vi.fn().mockResolvedValue({ _id: "CA", governmentType: "presidential" }),
          };
        }
        if (name === "electedOfficials") {
          return {
            findOne: vi.fn().mockImplementation((query: any) =>
              query.officeType === "president"
                ? Promise.resolve({
                    _id: new ObjectId(),
                    countryId: "CA",
                    officeType: "president",
                    characterId: presidentId,
                    electedAt: new Date("2048-01-20"),
                  })
                : Promise.resolve(null)
            ),
            find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
          };
        }
        if (name === "characters") {
          return {
            findOne: vi.fn().mockImplementation((query: any) => {
              if (query._id?.toString() === presidentId.toString())
                return Promise.resolve(presidentChar);
              if (query._id?.toString() === oppositionId.toString())
                return Promise.resolve(oppositionChar);
              return Promise.resolve(null);
            }),
          };
        }
        if (name === "politicalParties") {
          return {
            findOne: vi
              .fn()
              .mockImplementation((query: any) =>
                Promise.resolve(
                  parties.find(
                    (p) => p.sequentialId === query.sequentialId && p.countryId === "CA"
                  ) ?? null
                )
              ),
            find: vi.fn().mockImplementation((query: any) => {
              const requested = query.sequentialId?.$in as number[] | undefined;
              const rows = requested
                ? parties.filter((p) => requested.includes(p.sequentialId))
                : parties;
              return { toArray: vi.fn().mockResolvedValue(rows) };
            }),
          };
        }
        if (name === "governmentFormations") {
          return {
            // The monarchy-era formation: no Prime Minister any more, but the
            // Commons seats still decide who leads the opposition.
            findOne: vi.fn().mockResolvedValue({
              _id: "CA",
              countryId: "CA",
              pmCharacterId: null,
              governingPartyId: null,
              seatsByParty: { "5": 120, "2": 90 },
              totalSeats: 265,
            }),
          };
        }
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
        };
      }),
    };
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Db);

    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(new Request("http://localhost/api/country/ca/legislature/leaders"), {
      params: Promise.resolve({ code: "ca" }),
    });

    expect(response.status).toBe(200);
    const data = await response.json();

    // The route reports the live system.
    expect(data.governmentType).toBe("presidential");
    expect(data.headOfGovernmentTitle).toBe("President");
    expect(data.primeMinister).toMatchObject({
      characterId: presidentId.toString(),
      isNPP: false,
      characterName: "Grace Santos",
      party: "National Unity",
    });
    // The President's own party is the governing party, so the opposition
    // leader is the chair of the largest OTHER party, not the President.
    expect(data.oppositionLeader).toMatchObject({
      characterId: oppositionId.toString(),
      isNPP: false,
      characterName: "Thomas Bell",
      party: "Reform Conservatives",
    });
  });

  it("falls back to the plurality exclusion when the President holds no party", async () => {
    const presidentId = new ObjectId();
    const pluralityChairId = new ObjectId();
    const parties = [
      {
        _id: "party-1",
        sequentialId: 1,
        countryId: "CA",
        name: "Sovereign Canada",
        chairId: pluralityChairId,
        viceChairId: null,
      },
    ];

    const { getDb } = await import("@/lib/mongodb");
    const mockDb = {
      collection: vi.fn((name: string) => {
        if (name === "countryState") {
          return {
            findOne: vi.fn().mockResolvedValue({ _id: "CA", governmentType: "presidential" }),
          };
        }
        if (name === "electedOfficials") {
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: new ObjectId(),
              countryId: "CA",
              officeType: "president",
              characterId: presidentId,
              electedAt: new Date("2048-01-20"),
            }),
            find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
          };
        }
        if (name === "characters") {
          return {
            findOne: vi.fn().mockImplementation((query: any) => {
              if (query._id?.toString() === presidentId.toString())
                return Promise.resolve({
                  _id: presidentId,
                  name: "Grace Santos",
                  party: undefined,
                  currentOffice: { type: "president" },
                  updatedAt: new Date("2048-01-20"),
                });
              if (query._id?.toString() === pluralityChairId.toString())
                return Promise.resolve({
                  _id: pluralityChairId,
                  name: "Marie Fontaine",
                  party: "1",
                  currentOffice: { type: "commons" },
                  updatedAt: new Date("2048-02-02"),
                });
              return Promise.resolve(null);
            }),
          };
        }
        if (name === "politicalParties") {
          return {
            findOne: vi
              .fn()
              .mockImplementation((query: any) =>
                Promise.resolve(parties.find((p) => p.sequentialId === query.sequentialId) ?? null)
              ),
            find: vi.fn().mockImplementation(() => ({
              toArray: vi.fn().mockResolvedValue(parties),
            })),
          };
        }
        if (name === "governmentFormations") {
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: "CA",
              countryId: "CA",
              pmCharacterId: null,
              seatsByParty: { "1": 140, "2": 60 },
              totalSeats: 265,
            }),
          };
        }
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
        };
      }),
    };
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Db);

    const { GET } = await import("@/app/api/country/[code]/legislature/leaders/route");
    const response = await GET(new Request("http://localhost/api/country/ca/legislature/leaders"), {
      params: Promise.resolve({ code: "ca" }),
    });

    expect(response.status).toBe(200);
    const data = await response.json();
    // An independent President governs no party, so every party is measured
    // as opposition and the largest one's chair leads it.
    expect(data.primeMinister).toMatchObject({ characterName: "Grace Santos", party: null });
    expect(data.oppositionLeader).toMatchObject({ characterName: "Marie Fontaine" });
  });
});
