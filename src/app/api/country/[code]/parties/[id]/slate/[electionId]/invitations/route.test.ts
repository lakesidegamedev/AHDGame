import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (db: unknown, fn: (tx: unknown) => unknown) => fn(db),
}));
vi.mock("@/lib/parties/antiAbuseGuards", () => ({
  getPartyNppControlStatus: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/db/recruitmentSlateLookup", () => ({
  ensureSlate: vi.fn(async () => ({ _id: new ObjectId(), archivedAt: null })),
}));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/db/partyLookup", () => ({ findPartyBySequentialId: vi.fn() }));
vi.mock("@/lib/slateAuthority", () => ({
  resolveSlateAuthority: vi.fn(),
  getSlateAcceptanceStatBonus: vi.fn(),
}));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn() }));

const ELECTION_ID = "507f1f77bcf86cd799439011";
const CANDIDATE_ID = "507f1f77bcf86cd799439012";

function postRequest(body: Record<string, unknown>): Request {
  return new Request(
    "http://localhost/api/country/us/parties/1/slate/" + ELECTION_ID + "/invitations",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }
  );
}

describe("POST .../slate/[electionId]/invitations", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("elections");

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { isAdmin: false, character: { _id: new ObjectId(), name: "Chair" } },
    } as never);

    const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      sequentialId: 1,
      countryId: "US",
      name: "Test Party",
    } as never);

    const { resolveSlateAuthority } = await import("@/lib/slateAuthority");
    vi.mocked(resolveSlateAuthority).mockResolvedValue({
      canManage: true,
      assignerRole: "national_chair",
      assignerRoleLabel: "National Chair",
      getsStateAcceptanceBuff: false,
    } as never);

    const { getCurrentTurn } = await import("@/lib/turn/currentTurn");
    vi.mocked(getCurrentTurn).mockResolvedValue(10);
  });

  it("rejects assigning a candidate once the primary has closed (general phase)", async () => {
    // General phase: status still "active" but the primary boundary has passed.
    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: new ObjectId(ELECTION_ID),
      countryId: "US",
      electionType: "house",
      state: "US_AZ",
      status: "active",
      primaryEndTurn: 5,
    });

    const { POST } = await import("./route");
    const response = await POST(postRequest({ candidateType: "npp", candidateId: CANDIDATE_ID }), {
      params: Promise.resolve({ code: "us", id: "1", electionId: ELECTION_ID }),
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toMatch(/primary has ended/i);
  });

  it("allows assigning a candidate while the primary is still open", async () => {
    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: new ObjectId(ELECTION_ID),
      countryId: "US",
      electionType: "house",
      state: "US_AZ",
      status: "active",
      primaryEndTurn: 20, // currentTurn 10 < 20 → primary still open
    });

    const { POST } = await import("./route");
    const response = await POST(postRequest({ candidateType: "npp", candidateId: CANDIDATE_ID }), {
      params: Promise.resolve({ code: "us", id: "1", electionId: ELECTION_ID }),
    });

    // Past the primary-phase gate: it proceeds into NPP-control / slate logic
    // (which this test does not fully wire), so it must NOT return the
    // primary-closed 409.
    if (response.status === 409) {
      const body = (await response.json()) as { error: string };
      expect(body.error).not.toMatch(/primary has ended/i);
    }
  });

  // Formerly-regional parties (Plaid Cymru, SNP, the NI parties) stand
  // UK-wide. A chair may slate them into any region; geography is no longer a
  // filing gate, only org and the electorate decide how they do there.
  it("allows a formerly-regional party's candidate outside its historic home nation", async () => {
    const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      sequentialId: 4,
      countryId: "UK",
      name: "Plaid Cymru",
      abbreviation: "PC",
    } as never);

    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: new ObjectId(ELECTION_ID),
      countryId: "UK",
      electionType: "commons",
      state: "EMI",
      status: "active",
      primaryEndTurn: 20,
    });

    const { POST } = await import("./route");
    const response = await POST(postRequest({ candidateType: "npp", candidateId: CANDIDATE_ID }), {
      params: Promise.resolve({ code: "uk", id: "4", electionId: ELECTION_ID }),
    });

    if (response.status === 400) {
      const body = (await response.json()) as { error: string };
      expect(body.error).not.toMatch(/does not stand for election in this region/i);
    }
  });

  it("allows a formerly-regional party's candidate inside its historic home nation", async () => {
    const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      sequentialId: 4,
      countryId: "UK",
      name: "Plaid Cymru",
      abbreviation: "PC",
    } as never);

    db.collectionMocks["elections"]!.findOne.mockResolvedValue({
      _id: new ObjectId(ELECTION_ID),
      countryId: "UK",
      electionType: "commons",
      state: "WAL",
      status: "active",
      primaryEndTurn: 20,
    });

    const { POST } = await import("./route");
    const response = await POST(postRequest({ candidateType: "npp", candidateId: CANDIDATE_ID }), {
      params: Promise.resolve({ code: "uk", id: "4", electionId: ELECTION_ID }),
    });

    if (response.status === 400) {
      const body = (await response.json()) as { error: string };
      expect(body.error).not.toMatch(/does not stand for election in this region/i);
    }
  });

  it.each([true, false])(
    "fences an NPP slate invitation when party admission is %s",
    async (matched) => {
      db.collectionMocks["elections"]!.findOne.mockResolvedValue({
        _id: new ObjectId(ELECTION_ID),
        countryId: "US",
        electionType: "house",
        state: "US_AZ",
        status: "active",
        primaryEndTurn: 20,
      });
      const cursor = { toArray: vi.fn().mockResolvedValue([]), project: vi.fn().mockReturnThis() };
      db.collectionMocks["elections"]!.find.mockReturnValue(cursor);
      for (const name of ["slateCandidates", "electionCandidates"]) {
        db.collection(name);
        db.collectionMocks[name]!.find.mockReturnValue(cursor);
      }
      db.collectionMocks["slateCandidates"]!.findOne.mockResolvedValue(null);
      db.collection("npps");
      db.collectionMocks["npps"]!.findOne.mockResolvedValue({
        _id: new ObjectId(CANDIDATE_ID),
        countryId: "US",
        party: "1",
        homeState: "US_AZ",
        name: "NPP",
        retiredAt: null,
        personality: { loyalty: 50, ambition: 50, stubbornness: 50 },
      });
      db.collectionMocks["npps"]!.updateOne.mockResolvedValue({ matchedCount: matched ? 1 : 0 });
      const { POST } = await import("./route");
      const response = await POST(
        postRequest({ candidateType: "npp", candidateId: CANDIDATE_ID }),
        {
          params: Promise.resolve({ code: "us", id: "1", electionId: ELECTION_ID }),
        }
      );
      expect(response.status).toBe(matched ? 200 : 409);
      expect(db.collectionMocks["slateCandidates"]!.insertOne).toHaveBeenCalledTimes(
        matched ? 1 : 0
      );
    }
  );

  describe("assignment cap", () => {
    function openRace() {
      db.collectionMocks["elections"]!.findOne.mockResolvedValue({
        _id: new ObjectId(ELECTION_ID),
        countryId: "US",
        electionType: "house",
        state: "US_AZ",
        status: "active",
        primaryEndTurn: 20,
      });
    }

    function stubFind(collection: string, docs: unknown[]) {
      db.collection(collection);
      db.collectionMocks[collection]!.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue(docs),
      });
    }

    function slateRow(candidateId: string, status: string) {
      return { candidateId: new ObjectId(candidateId), status };
    }

    function activeNppCandidacy(characterId: string) {
      return { characterId: new ObjectId(characterId), status: "active", isNPP: true };
    }

    const OTHER_A = "507f1f77bcf86cd799439021";
    const OTHER_B = "507f1f77bcf86cd799439022";
    const OTHER_C = "507f1f77bcf86cd799439023";

    async function assign() {
      const { POST } = await import("./route");
      return POST(postRequest({ candidateType: "npp", candidateId: CANDIDATE_ID }), {
        params: Promise.resolve({ code: "us", id: "1", electionId: ELECTION_ID }),
      });
    }

    it("rejects a fourth assignment, counting players and NPPs in one pool", async () => {
      openRace();
      stubFind("slateCandidates", [
        slateRow(OTHER_A, "invited"),
        slateRow(OTHER_B, "accepted"),
        slateRow(OTHER_C, "filed"),
      ]);
      stubFind("electionCandidates", []);

      const response = await assign();

      expect(response.status).toBe(409);
      const body = (await response.json()) as { error: string };
      expect(body.error).toMatch(/already has 3 assigned candidates/i);
    });

    it("counts an autopilot NPP candidacy that has no slate row", async () => {
      openRace();
      stubFind("slateCandidates", [slateRow(OTHER_A, "accepted"), slateRow(OTHER_B, "filed")]);
      stubFind("electionCandidates", [activeNppCandidacy(OTHER_C)]);

      const response = await assign();

      expect(response.status).toBe(409);
      const body = (await response.json()) as { error: string };
      expect(body.error).toMatch(/already has 3 assigned candidates/i);
    });

    it("lets a declined row free its slot", async () => {
      openRace();
      stubFind("slateCandidates", [
        slateRow(OTHER_A, "accepted"),
        slateRow(OTHER_B, "filed"),
        slateRow(OTHER_C, "declined"),
      ]);
      stubFind("electionCandidates", []);

      const response = await assign();

      if (response.status === 409) {
        const body = (await response.json()) as { error: string };
        expect(body.error).not.toMatch(/already has 3 assigned candidates/i);
      }
    });

    it("does not charge a candidate for the slot they already hold", async () => {
      // Re-assigning someone already on the slate must reach the specific
      // "already on the slate" answer, not be turned away as if the race were
      // full by their own row.
      openRace();
      stubFind("slateCandidates", [
        slateRow(CANDIDATE_ID, "accepted"),
        slateRow(OTHER_A, "filed"),
        slateRow(OTHER_B, "filed"),
      ]);
      stubFind("electionCandidates", []);

      const response = await assign();

      if (response.status === 409) {
        const body = (await response.json()) as { error: string };
        expect(body.error).not.toMatch(/already has 3 assigned candidates/i);
      }
    });
  });
});
