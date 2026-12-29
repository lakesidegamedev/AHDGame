import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { getDb } from "@/lib/mongodb";
import { processCabinetNominationLifecycle } from "@/lib/cabinetNominationLifecycle";
import { processFomcNominationLifecycle } from "@/lib/fomcNominationLifecycle";
import { processScotusNominationLifecycle } from "./scotusNominationLifecycle";
import { createNotifications } from "@/lib/notifications";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/gameState", () => ({
  getGameState: vi.fn(async () => ({ currentTurn: 10 })),
  getGameStateCore: vi.fn(async () => ({ currentTurn: 10 })),
  getCachedGameStateCore: vi.fn(async () => ({ currentTurn: 10 })),
}));
vi.mock("@/lib/notifications", () => ({ createNotifications: vi.fn(async () => {}) }));
vi.mock("@/lib/discordWebhooks", () => ({
  sendCountryGameEvent: vi.fn(async () => {}),
  DISCORD_COLORS: { scotusRuling: 0 },
}));
vi.mock("@/lib/analytics/officeTransitionAnalytics", () => ({
  captureOfficeTransition: vi.fn(async () => {}),
}));
vi.mock("@/lib/achievements", () => ({ awardAchievement: vi.fn(async () => true) }));

const now = new Date("2026-12-08T12:00:00Z");
const runners = {
  cabinetNominations: processCabinetNominationLifecycle,
  fomcNominations: processFomcNominationLifecycle,
  scotusNominations: processScotusNominationLifecycle,
};

beforeEach(() => vi.clearAllMocks());

it.each(Object.entries(runners))(
  "%s skips chamber preloads without active ballots",
  async (_name, run) => {
    const { db, memory } = createTransactionalMemoryDb();
    vi.mocked(getDb).mockResolvedValue(db);
    const officials = vi.spyOn(memory.collection("electedOfficials"), "find");
    const npps = vi.spyOn(memory.collection("npps"), "find");
    await run(now);
    expect(officials).not.toHaveBeenCalled();
    expect(npps).not.toHaveBeenCalled();
  }
);

it.each(Object.entries(runners))(
  "%s batches catch-up votes across countries and preserves existing votes",
  async (name, run) => {
    const { db, memory } = createTransactionalMemoryDb();
    vi.mocked(getDb).mockResolvedValue(db);
    const us = new ObjectId();
    const ng = new ObjectId();
    memory.seed("npps", [
      { _id: us, party: "democrat" },
      { _id: ng, party: "apc" },
    ]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId: "US",
        officeType: "senate",
        isNPP: true,
        nppId: us,
        party: "democrat",
        seatsHeld: 3,
      },
      {
        _id: new ObjectId(),
        countryId: "NG",
        officeType: "senate",
        isNPP: true,
        nppId: ng,
        party: "apc",
        seatsHeld: 7,
      },
    ]);
    const nominations = ["US", "US", "NG"].map((countryId, index) => ({
      _id: new ObjectId(),
      countryId,
      status: "active",
      votingEndsOnTurn: 20,
      nomineeParty: countryId === "US" ? "democrat" : "apc",
      votes: index === 1 ? { [`npp_${us}`]: "against" } : {},
      votesFor: 0,
      votesAgainst: index === 1 ? 3 : 0,
      votesAbstain: 0,
    }));
    memory.seed(name, nominations);
    const collection = memory.collection(name);
    const votes = vi.spyOn(collection, "bulkWrite");
    const singleWrites = vi.spyOn(collection, "updateOne");
    const officials = vi.spyOn(memory.collection("electedOfficials"), "find");
    const npps = vi.spyOn(memory.collection("npps"), "find");
    await run(now);
    expect(votes).toHaveBeenCalledTimes(1);
    expect(votes.mock.calls[0][0]).toHaveLength(2);
    // The memory driver's bulkWrite invokes updateOne for each submitted operation.
    expect(singleWrites).toHaveBeenCalledTimes(2);
    expect(officials).toHaveBeenCalledTimes(1);
    expect(npps).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ projection: { party: 1 } })
    );
    expect(collection.docs.map((nom) => [nom.votesFor, nom.votesAgainst])).toEqual([
      [3, 0],
      [0, 3],
      [7, 0],
    ]);
    expect(collection.docs[2].votes).toEqual({ [`npp_${ng}`]: "for" });
    await run(now);
    expect(votes).toHaveBeenCalledTimes(1);
  }
);

it("FOMC resolves multiple seats using one bank read, one tally and one bank batch", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  vi.mocked(getDb).mockResolvedValue(db);
  const senator = new ObjectId();
  const nominee = new ObjectId();
  const userId = new ObjectId();
  memory.seed("characters", [{ _id: nominee, userId }, { _id: senator }]);
  memory.seed("electedOfficials", [
    {
      _id: new ObjectId(),
      countryId: "NG",
      officeType: "senate",
      characterId: senator,
      seatsHeld: 5,
    },
  ]);
  memory.seed("centralBanks", [
    {
      _id: "NG",
      countryId: "NG",
      fomcBoard: [1, 2].map((seatId) => ({ seatId: String(seatId), occupantType: "vacant" })),
    },
  ]);
  memory.seed(
    "fomcNominations",
    [1, 2].map((seatId) => ({
      _id: new ObjectId(),
      countryId: "NG",
      bankId: "NG",
      seatId: String(seatId),
      status: "active",
      votingEndsOnTurn: 10,
      nomineeCharacterId: nominee,
      occupantType: "player",
      nomineeName: "Nominee",
      makeChair: false,
      votes: { [String(senator)]: "for" },
    }))
  );
  const banks = vi.spyOn(memory.collection("centralBanks"), "find");
  const bankWrites = vi.spyOn(memory.collection("centralBanks"), "bulkWrite");
  const officials = vi.spyOn(memory.collection("electedOfficials"), "find");
  expect(await processFomcNominationLifecycle(now)).toEqual({
    nominationsProcessed: 2,
    confirmed: 2,
    rejected: 0,
  });
  expect(banks).toHaveBeenCalledTimes(1);
  expect(bankWrites).toHaveBeenCalledTimes(1);
  expect(officials).toHaveBeenCalledTimes(1);
  expect(memory.collection("centralBanks").docs[0].fomcBoard).toEqual([
    expect.objectContaining({ seatId: "1", characterId: nominee }),
    expect.objectContaining({ seatId: "2", characterId: nominee }),
  ]);
  expect(vi.mocked(createNotifications).mock.calls.at(-1)?.[0]).toHaveLength(2);
});

it("court confirmations batch seat writes and project ideology inputs without domain positions", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  vi.mocked(getDb).mockResolvedValue(db);
  const senator = new ObjectId();
  const nominee = new ObjectId();
  memory.seed("characters", [{ _id: senator }]);
  memory.seed("npps", [{ _id: nominee, policies: { economic: 2, social: -4 } }]);
  memory.seed("politicalParties", [
    {
      _id: new ObjectId(),
      countryId: "US",
      sequentialId: 12,
      economicPosition: -2,
      socialPosition: 4,
    },
  ]);
  memory.seed("electedOfficials", [
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "senate",
      characterId: senator,
      seatsHeld: 5,
    },
  ]);
  memory.seed(
    "supremeCourtSeats",
    [1, 2].map((seatNumber) => ({ _id: new ObjectId(), countryId: "US", seatNumber }))
  );
  memory.seed(
    "scotusNominations",
    [1, 2].map((seatNumber) => ({
      _id: new ObjectId(),
      countryId: "US",
      seatNumber,
      status: "active",
      votingEndsOnTurn: 10,
      nomineeMode: "npp",
      nomineeNppId: nominee,
      nomineeName: "Scholar",
      nomineeParty: "12",
      votes: { [String(senator)]: "for" },
    }))
  );
  const seats = vi.spyOn(memory.collection("supremeCourtSeats"), "bulkWrite");
  const npps = vi.spyOn(memory.collection("npps"), "find");
  const parties = vi.spyOn(memory.collection("politicalParties"), "find");
  const officials = vi.spyOn(memory.collection("electedOfficials"), "find");
  expect(await processScotusNominationLifecycle(now, db)).toEqual({
    nominationsProcessed: 2,
    confirmed: 2,
    rejected: 0,
  });
  expect(seats).toHaveBeenCalledTimes(1);
  expect(parties).toHaveBeenCalledTimes(1);
  expect(officials).toHaveBeenCalledTimes(1);
  expect(npps).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      projection: { avatarUrl: 1, "policies.economic": 1, "policies.social": 1 },
    })
  );
  for (const seat of memory.collection("supremeCourtSeats").docs) {
    expect(seat).toMatchObject({ economicLean: 0.6, socialLean: -1.2, isDivergent: true });
  }
});

it("cabinet ballots after a VP confirmation exclude the nominee's vacated Senate seat", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  vi.mocked(getDb).mockResolvedValue(db);
  const nominee = new ObjectId();
  const houseVoter = new ObjectId();
  const president = new ObjectId();
  memory.seed("characters", [{ _id: nominee }, { _id: houseVoter }]);
  memory.seed("electedOfficials", [
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "senate",
      characterId: nominee,
      seatsHeld: 1,
    },
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "house",
      characterId: houseVoter,
      seatsHeld: 1,
    },
    { _id: new ObjectId(), countryId: "US", officeType: "vicePresident", characterId: null },
  ]);
  memory.seed("cabinetNominations", [
    {
      _id: new ObjectId(),
      countryId: "US",
      positionId: "vicePresident",
      nomineeCharacterId: nominee,
      nomineeCharacterName: "VP",
      proposedByPresidentId: president,
      status: "active",
      votingEndsOnTurn: 9,
      votes: { [String(nominee)]: "for" },
      houseVotes: { [String(houseVoter)]: "for" },
    },
    {
      _id: new ObjectId(),
      countryId: "US",
      positionId: "secretary_of_state",
      nomineeCharacterId: new ObjectId(),
      nomineeCharacterName: "Secretary",
      proposedByPresidentId: president,
      status: "active",
      votingEndsOnTurn: 9,
      votes: { [String(nominee)]: "for" },
    },
  ]);
  await processCabinetNominationLifecycle(now);
  expect(memory.collection("cabinetNominations").docs.map((nom) => nom.status)).toEqual([
    "confirmed",
    "rejected",
  ]);
  expect(memory.collection("cabinetNominations").docs[1].votesFor).toBe(0);
});
