import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/gameState", () => {
  const getGameState = vi.fn().mockResolvedValue({ currentTurn: 410 });
  return { getGameState, getCachedGameStateCore: getGameState };
});
vi.mock("@/lib/cabinet/liveGameYear", () => ({
  getLiveGameYear: vi.fn().mockResolvedValue(1953),
  getManuallyEnabledSeats: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/cabinet/rosterEra", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cabinet/rosterEra")>()),
  resolveCabinetRoster: () => [
    { id: "secretary_of_treasury", name: "Secretary of the Treasury", order: 2 },
  ],
}));
vi.mock("@/lib/db/characterLookup", () => ({
  bulkFetchCharacterNames: vi.fn().mockResolvedValue(new Map()),
}));

let db: MockDb;

function seatMember(member: Record<string, unknown>) {
  db.collectionMocks["cabinetMembers"]!.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([member]),
  });
}

function emptyCursor() {
  return {
    toArray: vi.fn().mockResolvedValue([]),
    sort: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
  };
}

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  for (const name of [
    "cabinetMembers",
    "cabinetNominations",
    "electedOfficials",
    "characters",
    "politicalParties",
    "actingAppointmentCharges",
  ]) {
    db.collection(name);
  }
  db.collectionMocks["cabinetNominations"]!.find.mockReturnValue(emptyCursor());
  db.collectionMocks["politicalParties"]!.find.mockReturnValue(emptyCursor());
  db.collectionMocks["actingAppointmentCharges"]!.find.mockReturnValue(emptyCursor());
  db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue(null);

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
});

async function get() {
  const { GET } = await import("./route");
  return GET(new Request("http://localhost/api/whitehouse/cabinet?country=US"));
}

describe("GET /api/whitehouse/cabinet acting reporting", () => {
  it("reports a genuine acting holder as acting, with the turn it lapses", async () => {
    seatMember({
      _id: new ObjectId(),
      countryId: "US",
      positionId: "secretary_of_treasury",
      characterId: new ObjectId(),
      characterName: "A. Caretaker",
      acting: true,
      actingExpiresOnTurn: 424,
      createdAt: new Date(0),
    });

    const body = await (await get()).json();
    const position = body.positions.find((p: { id: string }) => p.id === "secretary_of_treasury");
    expect(position.member.acting).toBe(true);
    expect(position.member.actingExpiresOnTurn).toBe(424);
  });

  it("does not report a seat held by a non player party as acting", async () => {
    // Regression: this used to be computed as `isNPP ? true : false`, which
    // both hid real acting holders and mislabelled NPP-held seats.
    seatMember({
      _id: new ObjectId(),
      countryId: "US",
      positionId: "secretary_of_treasury",
      characterId: null,
      characterName: "Caretaker Party Minister",
      isNPP: true,
      nppId: new ObjectId(),
      createdAt: new Date(0),
    });

    const body = await (await get()).json();
    const position = body.positions.find((p: { id: string }) => p.id === "secretary_of_treasury");
    expect(position.member.acting).toBe(false);
    expect(position.member.isNPP).toBe(true);
  });

  it("recognizes a repaired singleplayer head of state as president with a visible roster", async () => {
    // Regression for the perma-HoS report: an SP world whose character holds
    // the presidency (the reconcileSingleplayerHeadOfState shape: character
    // office plus canonical electedOfficials president row) must see the
    // cabinet roster and be recognized as president.
    const hosId = new ObjectId();
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({ userId: hosId.toString() } as never);
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({ _id: hosId, name: "HoS Player" });
    db.collectionMocks["electedOfficials"]!.findOne.mockImplementation(async (filter: unknown) => {
      const f = filter as { officeType?: string };
      if (f.officeType === "president") {
        return { countryId: "US", officeType: "president", characterId: hosId };
      }
      return null;
    });
    seatMember({
      _id: new ObjectId(),
      countryId: "US",
      positionId: "secretary_of_treasury",
      characterId: new ObjectId(),
      characterName: "M. Ruiz",
      confirmedAt: new Date(0),
      createdAt: new Date(0),
    });

    const body = await (await get()).json();
    expect(body.isPresident).toBe(true);
    expect(body.positions.length).toBeGreaterThan(0);
    const position = body.positions.find((p: { id: string }) => p.id === "secretary_of_treasury");
    expect(position.member.characterName).toBe("M. Ruiz");
  });

  it("reports the viewer's own seat so the roster can offer Resign", async () => {
    const holderId = new ObjectId();
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({ userId: holderId.toString() } as never);
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: holderId,
      name: "Sitting Secretary",
    });
    seatMember({
      _id: new ObjectId(),
      countryId: "US",
      positionId: "secretary_of_treasury",
      characterId: holderId,
      characterName: "Sitting Secretary",
      createdAt: new Date(0),
    });

    const body = await (await get()).json();
    expect(body.myPositionId).toBe("secretary_of_treasury");
  });

  it("reports no seat for a signed-in viewer who holds none", async () => {
    const viewerId = new ObjectId();
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({ userId: viewerId.toString() } as never);
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: viewerId,
      name: "Just Visiting",
    });
    seatMember({
      _id: new ObjectId(),
      countryId: "US",
      positionId: "secretary_of_treasury",
      characterId: new ObjectId(),
      characterName: "Someone Else",
      createdAt: new Date(0),
    });

    const body = await (await get()).json();
    expect(body.myPositionId).toBeNull();
  });

  it("reports a confirmed holder as not acting", async () => {
    seatMember({
      _id: new ObjectId(),
      countryId: "US",
      positionId: "secretary_of_treasury",
      characterId: new ObjectId(),
      characterName: "M. Ruiz",
      confirmedAt: new Date(0),
      createdAt: new Date(0),
    });

    const body = await (await get()).json();
    const position = body.positions.find((p: { id: string }) => p.id === "secretary_of_treasury");
    expect(position.member.acting).toBe(false);
    expect(position.member.actingExpiresOnTurn).toBeNull();
  });
});

describe("GET /api/whitehouse/cabinet upper chamber flag", () => {
  it("reports senateConfirmsCabinet false for Canada and fills seats directly", async () => {
    db.collectionMocks["cabinetMembers"]!.find.mockReturnValue(emptyCursor());
    const { GET } = await import("./route");
    const res = await GET(
      new Request("http://localhost/api/whitehouse/cabinet?country=CA")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.senateConfirmsCabinet).toBe(false);
    expect(body.actingEnabled).toBe(false);
    expect(body.positions.length).toBeGreaterThan(0);
    expect(body.positions.every((p: { appointedWithoutConfirmation: boolean }) => p.appointedWithoutConfirmation)).toBe(true);
  });

  it("reports senateConfirmsCabinet true for the United States", async () => {
    const body = await (await get()).json();
    expect(body.senateConfirmsCabinet).toBe(true);
    const position = body.positions.find(
      (p: { id: string }) => p.id === "secretary_of_treasury"
    );
    expect(position.appointedWithoutConfirmation).toBe(false);
  });
});
