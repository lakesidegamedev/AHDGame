import { beforeEach, describe, expect, it, vi } from "vitest";
import { Db, ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/db/partyLookup", () => ({ findPartyBySequentialId: vi.fn() }));
const { mockGetGameState } = vi.hoisted(() => ({
  mockGetGameState: vi.fn().mockResolvedValue({ currentTurn: 5 }),
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: mockGetGameState,
  getCachedGameStateCore: mockGetGameState,
}));

/**
 * Regression guard for the CN whip-display bug: the national whippable-bills
 * route resolved party legislators with `officeType: { $in: chamberKeys }`.
 * CN delegates are stored under officeType "npcDelegate", not the chamber key
 * "npc", so the lookup matched nobody and the route returned an empty list —
 * CN bills never appeared in the whip panel. Sibling countries are unaffected
 * because their officeType equals their chamber key.
 */
describe("GET /api/country/[code]/parties/[id]/whippable-bills — CN chamber/office mapping", () => {
  let db: MockDb;
  const chairId = new ObjectId("507f1f77bcf86cd799439011");

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    db = createMockDb();

    db.collection("bills");
    db.collection("billWhips");
    db.collection("electedOfficials");

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { isAdmin: true, character: { _id: chairId } },
    } as never);

    const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      _id: "cn-ccp",
      sequentialId: 1,
      countryId: "CN",
      chairId: null,
      viceChairId: null,
      name: "CCP",
    } as never);
  });

  it.each(["regionalHeads", "regionalDelegates"] as const)(
    "surfaces both appointed %s chamber whips for a concurrent bill",
    async (mode) => {
      const { getGameState } = await import("@/lib/gameState");
      vi.mocked(getGameState).mockResolvedValue({
        currentTurn: 240,
        preset: "1991-default",
      } as never);
      db.collection("countryGameStates").findOne.mockResolvedValue({
        _id: "RU",
        ruFederalAssemblySinceTurn: 145,
        ruCouncilComposition: { mode },
      });
      const billId = new ObjectId();
      db.collectionMocks.bills!.find.mockReturnValue({
        toArray: async () => [
          {
            _id: billId,
            countryId: "RU",
            status: "active_both",
            currentChamber: "stateDuma",
            title: "Joint vote",
          },
        ],
      });
      db.collectionMocks.electedOfficials!.find.mockReturnValue({
        toArray: async () => [
          { officeType: "dumaDeputy", countryId: "RU", party: "1" },
          { officeType: "federationCouncilMember", countryId: "RU", party: "1" },
        ],
      });
      const { GET } = await import("./route");
      const response = await GET(
        new Request("http://localhost/api/country/ru/parties/1/whippable-bills"),
        {
          params: Promise.resolve({ code: "ru", id: "1" }),
        }
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.stateDuma).toHaveLength(1);
      expect(body.federationCouncil).toHaveLength(1);
      expect(db.collectionMocks.electedOfficials!.find).toHaveBeenCalledWith(
        expect.objectContaining({
          countryId: "RU",
          officeType: { $in: ["federationCouncilMember", "dumaDeputy"] },
        })
      );
      vi.mocked(getGameState).mockResolvedValue({ currentTurn: 5 } as never);
    }
  );

  it.each([
    ["majority_leader_house", "house"],
    ["majority_leader_senate", "senate"],
  ] as const)("allows the matching US %s chamber leader", async (role, chamber) => {
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { isAdmin: false, character: { _id: chairId } },
    } as never);
    db.collection("congressLeaders").findOne.mockImplementation(async (query: unknown) => {
      const q = query as { role?: { $in?: string[] }; characterId?: ObjectId; party?: string };
      return q.role?.$in?.includes(role) && q.characterId?.equals(chairId) && q.party === "1"
        ? { role, characterId: chairId, party: "1" }
        : null;
    });
    const { GET } = await import("./route");
    const response = await GET(
      new Request("http://localhost/api/country/us/parties/1/whippable-bills"),
      { params: Promise.resolve({ code: "us", id: "1" }) }
    );
    expect(response.status).toBe(200);
    expect(db.collection("congressLeaders").findOne).toHaveBeenCalledWith(
      expect.objectContaining({ role: { $in: expect.arrayContaining([role]) }, party: "1" })
    );
    expect(chamber).toBe(role.endsWith("house") ? "house" : "senate");
  });

  it.each([
    { role: "majority_leader_house", party: "2", code: "us" },
    { role: "member", party: "1", code: "us" },
    { role: "majority_leader_house", party: "1", code: "uk" },
  ])(
    "denies a nonmatching or non-US chamber leader: $role / $party / $code",
    async ({ role, party, code }) => {
      const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
      vi.mocked(requireAuthWithCharacter).mockResolvedValue({
        ok: true,
        user: { isAdmin: false, character: { _id: chairId } },
      } as never);
      db.collection("congressLeaders").findOne.mockImplementation(async (query: unknown) => {
        const q = query as { party?: string; characterId?: ObjectId; role?: { $in?: string[] } };
        return q.party === party && q.characterId?.equals(chairId) && q.role?.$in?.includes(role)
          ? { role, party, characterId: chairId }
          : null;
      });
      const { GET } = await import("./route");
      const response = await GET(
        new Request(`http://localhost/api/country/${code}/parties/1/whippable-bills`),
        { params: Promise.resolve({ code, id: "1" }) }
      );
      expect(response.status).toBe(403);
    }
  );

  it("surfaces a CN NPC bill when the party has an npcDelegate, keyed by chamber 'npc'", async () => {
    const billId = new ObjectId("507f1f77bcf86cd799439021");

    db.collectionMocks["bills"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: billId,
          title: "Public Security and Criminal Justice Reform Act",
          status: "active",
          currentChamber: "npc",
          countryId: "CN",
          votingEndsOnTurn: 208,
        },
      ]),
    } as never);

    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([{ officeType: "npcDelegate", countryId: "CN", party: "1" }]),
    } as never);

    db.collectionMocks["billWhips"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    } as never);

    const { GET } = await import("./route");
    const response = await GET(
      new Request("http://localhost/api/country/cn/parties/1/whippable-bills"),
      { params: Promise.resolve({ code: "cn", id: "1" }) }
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<
      string,
      Array<{ bill: { id: string; title: string } }>
    >;

    // Bill must appear under the chamber KEY "npc" (what the UI indexes by).
    expect(body.npc).toHaveLength(1);
    expect(body.npc?.[0]?.bill.title).toBe("Public Security and Criminal Justice Reform Act");

    // The legislator lookup must resolve the chamber key to the office type
    // "npcDelegate" (and stay country-scoped), not query the raw chamber key.
    const officialsFilter = db.collectionMocks["electedOfficials"]!.find.mock.calls[0]![0] as {
      officeType?: { $in?: string[] };
      countryId?: string;
    };
    expect(officialsFilter.officeType?.$in).toContain("npcDelegate");
    expect(officialsFilter.countryId).toBe("CN");
  });
});
