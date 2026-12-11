import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

function makeRequest(search = "") {
  return new Request(`http://localhost/api/country/us/parties${search}`);
}

describe("GET /api/country/[code]/parties", () => {
  let db: MockDb;
  let partyObjectId: ObjectId;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    db = createMockDb();
    partyObjectId = new ObjectId();

    // One party with no leadership so leader/member sub-queries stay empty.
    const partyDoc = {
      _id: partyObjectId,
      sequentialId: 7,
      countryId: "US",
      name: "Test Party",
      abbreviation: "TP",
      color: "#123456",
      discordInviteUrl: null,
      economicPosition: 0,
      socialPosition: 0,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      treasury: 0,
      isDefault: false,
      regimeStatus: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };

    db.collectionMocks.politicalParties = db.collection("politicalParties");
    db.collectionMocks.politicalParties.find.mockReturnValue({
      project: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([partyDoc]),
    });

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("includes objectId (24-char hex _id) so the merge form can send targetPartyId", async () => {
    const { GET } = await import("./route");
    const res = await GET(makeRequest(), { params: Promise.resolve({ code: "us" }) });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.parties).toHaveLength(1);
    const [party] = body.parties;
    expect(party.objectId).toBe(partyObjectId.toString());
  });

  it("returns playerCount (0 when no members)", async () => {
    const { GET } = await import("./route");
    const res = await GET(makeRequest(), { params: Promise.resolve({ code: "us" }) });
    const body = await res.json();
    const [party] = body.parties;
    expect(party.playerCount).toBe(0);
    expect(party).not.toHaveProperty("organizationByRegion");
    expect(db.collection("statePartyOrg").find).not.toHaveBeenCalled();
  });

  it("optionally returns regional organization with one country-scoped projected read", async () => {
    const org = db.collection("statePartyOrg");
    org.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { partyId: "7", stateId: "CA", organization: 42.75 },
        { partyId: "7", stateId: "NY", organization: 0 },
      ]),
    });
    const { GET } = await import("./route");
    const res = await GET(makeRequest("?includeRegionalOrg=1"), {
      params: Promise.resolve({ code: "us" }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).parties[0].organizationByRegion).toEqual({ CA: 42.75, NY: 0 });
    expect(org.find).toHaveBeenCalledExactlyOnceWith(
      { countryId: "US", partyId: { $in: ["7"] } },
      { projection: { _id: 0, partyId: 1, stateId: 1, organization: 1 } }
    );
  });

  it("returns an empty regional organization map for a party without organization rows", async () => {
    const { GET } = await import("./route");
    const res = await GET(makeRequest("?includeRegionalOrg=1"), {
      params: Promise.resolve({ code: "us" }),
    });
    expect((await res.json()).parties[0].organizationByRegion).toEqual({});
  });

  it("optionally includes the live frontier for creation, with null for empty parties", async () => {
    const { GET } = await import("./route");
    const response = await GET(makeRequest("?includeFrontier=1"), {
      params: Promise.resolve({ code: "us" }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).parties[0]).toMatchObject({
      frontierRegions: null,
      membershipMode: "open",
    });
  });

  it("excludes defunct (merged-away) parties from the active listing", async () => {
    const { GET } = await import("./route");
    await GET(makeRequest(), { params: Promise.resolve({ code: "us" }) });

    const filter = db.collectionMocks.politicalParties!.find.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(filter.isDefunct).toEqual({ $ne: true });
  });

  it("can include party organization totals in the parties response", async () => {
    db.collectionMocks.statePartyOrg = db.collection("statePartyOrg");
    db.collectionMocks.statePartyOrg.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: "7", totalOrg: 42 }]),
    });

    const { GET } = await import("./route");
    const res = await GET(makeRequest("?includeOrg=1"), {
      params: Promise.resolve({ code: "us" }),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.orgParties).toEqual([
      {
        id: "7",
        name: "Test Party",
        abbreviation: "TP",
        color: "#123456",
        totalOrg: 42,
      },
    ]);
    expect(db.collectionMocks.statePartyOrg.aggregate).toHaveBeenCalledWith([
      {
        $match: {
          countryId: "US",
          partyId: { $in: ["7"] },
          organization: { $gt: 0 },
        },
      },
      { $group: { _id: "$partyId", totalOrg: { $sum: "$organization" } } },
    ]);
  });
});
