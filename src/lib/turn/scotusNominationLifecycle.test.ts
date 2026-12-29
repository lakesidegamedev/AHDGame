vi.mock("@/lib/db/sessionDb", () => {
  let effects: Array<() => Promise<unknown>> = [];
  return {
    withSessionDb: async (_db: unknown, work: (db: unknown) => Promise<unknown>) => {
      effects = [];
      const result = await work(_db);
      for (const effect of effects) await effect();
      return result;
    },
    afterCommit: async (_db: unknown, effect: () => Promise<unknown>) => {
      effects.push(effect);
    },
    unboundDb: (db: unknown) => db,
    boundSession: () => undefined,
  };
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { bulkOps, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { DIVERGENT_TENURE_FLOOR_TURNS } from "@/lib/scotus/tenure";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/gameState", () => {
  const read = vi.fn();
  return { getGameState: read, getGameStateCore: read };
});
vi.mock("@/lib/notifications", () => ({ createNotifications: vi.fn() }));
vi.mock("@/lib/achievements", () => ({ awardAchievement: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/congress/governmentVoteBreakdown", () => {
  const computeCabinetNominationTally = vi.fn();
  return {
    computeCabinetNominationTally,
    computeCabinetNominationTallies: vi.fn(
      async (_db, _country, nominations) =>
        new Map(
          await Promise.all(
            nominations.map(async (nom: { _id: ObjectId }) => [
              nom._id.toString(),
              await computeCabinetNominationTally(),
            ])
          )
        )
    ),
  };
});
vi.mock("@/lib/discordWebhooks", () => ({
  sendCountryGameEvent: vi.fn().mockResolvedValue(undefined),
  DISCORD_COLORS: { scotusRuling: 0x4b2e83 },
}));

// The first test pays the cold import of the countries-config graph that
// scotusNominationLifecycle pulls in for the chamber label.
describe("processScotusNominationLifecycle", { timeout: 60000 }, () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const { getGameState } = await import("@/lib/gameState");
    vi.mocked(getGameState).mockResolvedValue({ currentTurn: 100 } as never);
    db.collection("scotusNominations");
    db.collection("supremeCourtSeats");
    db.collection("characters");
    db.collection("npps");
    db.collection("politicalParties");
    db.collection("electedOfficials");
    db.collectionMocks.scotusNominations!.bulkWrite.mockImplementation(async (ops) => ({
      matchedCount: ops.length,
      modifiedCount: ops.length,
    }));
  });

  it("seats a confirmed NPP nominee, flips isDivergent, and computes ideology as 65% personal + 35% party", async () => {
    const nomineeNppId = new ObjectId();
    const nomination = {
      _id: new ObjectId(),
      countryId: "US",
      seatNumber: 5,
      status: "active",
      nomineeMode: "npp",
      nomineeCharacterId: null,
      nomineeNppId,
      nomineeName: "NPP Legal Scholar",
      nomineeParty: "12",
      votes: {},
      votingEndsOnTurn: 90, // already expired vs currentTurn=100
    };
    db.collectionMocks.scotusNominations!.find.mockImplementation(
      (query: Record<string, unknown>) => {
        const orClause = (query?.$or as Array<{ votingEndsOnTurn?: Record<string, unknown> }>)?.[0]
          ?.votingEndsOnTurn;
        const isExpiredQuery = !!orClause && "$lte" in orClause;
        return { toArray: vi.fn().mockResolvedValue(isExpiredQuery ? [nomination] : []) } as never;
      }
    );

    const { computeCabinetNominationTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeCabinetNominationTally).mockResolvedValue({
      votesFor: 55,
      votesAgainst: 45,
      votesAbstain: 0,
    } as never);

    db.collectionMocks.npps!.find.mockReturnValue({
      toArray: async () => [{ _id: nomineeNppId, policies: { economic: 2, social: -4 } }],
    } as never);
    db.collectionMocks.politicalParties!.find.mockReturnValue({
      toArray: async () => [
        { sequentialId: 12, countryId: "US", economicPosition: -2, socialPosition: 4 },
      ],
    } as never);

    const { processScotusNominationLifecycle } = await import("./scotusNominationLifecycle");
    const result = await processScotusNominationLifecycle(new Date(0), db as unknown as Db);

    expect(result.confirmed).toBe(1);
    expect(result.rejected).toBe(0);

    // The shared ideology formula still uses the nominee and party positions.
    expect(bulkOps(db.collectionMocks.supremeCourtSeats!.bulkWrite)).toContainEqual([
      { countryId: "US", seatNumber: 5 },
      expect.objectContaining({
        $set: expect.objectContaining({
          justiceMode: "npp",
          justiceNppId: nomineeNppId,
          isDivergent: true,
          economicLean: 0.6,
          socialLean: -1.2,
          seatedAtTurn: 100,
          divergentHazardStartsTurn: 100 + DIVERGENT_TENURE_FLOOR_TURNS,
        }),
      }),
    ]);

    expect(bulkOps(db.collectionMocks.scotusNominations!.bulkWrite)).toContainEqual([
      { _id: nomination._id, status: "active" },
      expect.objectContaining({ $set: expect.objectContaining({ status: "confirmed" }) }),
    ]);

    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    expect(sendCountryGameEvent).toHaveBeenCalledWith(
      "US",
      expect.objectContaining({
        title: "Supreme Court Justice Confirmed",
        cardVoteSplit: [expect.objectContaining({ votesFor: 55, votesAgainst: 45 })],
      })
    );
  });

  it("records a confirmed player nominee in career history and awards the achievement", async () => {
    const nomineeCharacterId = new ObjectId();
    const nomineeUserId = new ObjectId();
    const nomination = {
      _id: new ObjectId(),
      countryId: "US",
      seatNumber: 3,
      status: "active",
      nomineeMode: "character",
      nomineeCharacterId,
      nomineeNppId: null,
      nomineeName: "Player Justice",
      nomineeParty: "12",
      proposedByPresidentId: new ObjectId(),
      votes: {},
      votingEndsOnTurn: 90,
    };
    db.collectionMocks.scotusNominations!.find.mockImplementation(
      (query: Record<string, unknown>) => {
        const orClause = (query?.$or as Array<{ votingEndsOnTurn?: Record<string, unknown> }>)?.[0]
          ?.votingEndsOnTurn;
        const isExpiredQuery = !!orClause && "$lte" in orClause;
        return { toArray: vi.fn().mockResolvedValue(isExpiredQuery ? [nomination] : []) } as never;
      }
    );
    const { computeCabinetNominationTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeCabinetNominationTally).mockResolvedValue({
      votesFor: 60,
      votesAgainst: 40,
      votesAbstain: 0,
    } as never);
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: nomineeCharacterId, userId: nomineeUserId }]),
    });
    db.collectionMocks.characters!.findOne.mockResolvedValue({
      _id: nomineeCharacterId,
      userId: nomineeUserId,
      economicPosition: 0,
      socialPosition: 0,
    });
    db.collectionMocks.politicalParties!.findOne.mockResolvedValue(null);

    const { processScotusNominationLifecycle } = await import("./scotusNominationLifecycle");
    const result = await processScotusNominationLifecycle(new Date(0), db as unknown as Db);
    expect(result.confirmed).toBe(1);

    expect(db.collectionMocks.characters!.bulkWrite).toHaveBeenCalledWith([
      {
        updateOne: {
          filter: { _id: nomineeCharacterId },
          update: {
            $push: {
              careerHistory: expect.objectContaining({
                type: "appointed",
                officeLabel: "Supreme Court Justice (Seat 3)",
                party: "12",
                partyCountryId: "US",
              }),
            },
          },
        },
      },
    ]);
    const { awardAchievement } = await import("@/lib/achievements");
    expect(awardAchievement).toHaveBeenCalledWith(
      nomineeUserId,
      "supreme_court_justice",
      nomineeCharacterId
    );
  });

  it("does not award or record anything when a nomination is rejected", async () => {
    const nomination = {
      _id: new ObjectId(),
      countryId: "US",
      seatNumber: 3,
      status: "active",
      nomineeMode: "character",
      nomineeCharacterId: new ObjectId(),
      nomineeNppId: null,
      nomineeName: "Player Justice",
      proposedByPresidentId: new ObjectId(),
      votes: {},
      votingEndsOnTurn: 90,
    };
    db.collectionMocks.scotusNominations!.find.mockImplementation(
      (query: Record<string, unknown>) => {
        const orClause = (query?.$or as Array<{ votingEndsOnTurn?: Record<string, unknown> }>)?.[0]
          ?.votingEndsOnTurn;
        const isExpiredQuery = !!orClause && "$lte" in orClause;
        return { toArray: vi.fn().mockResolvedValue(isExpiredQuery ? [nomination] : []) } as never;
      }
    );
    const { computeCabinetNominationTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeCabinetNominationTally).mockResolvedValue({
      votesFor: 40,
      votesAgainst: 60,
      votesAbstain: 0,
    } as never);
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks.characters!.findOne.mockResolvedValue(null);

    const { processScotusNominationLifecycle } = await import("./scotusNominationLifecycle");
    await processScotusNominationLifecycle(new Date(0), db as unknown as Db);

    const { awardAchievement } = await import("@/lib/achievements");
    expect(awardAchievement).not.toHaveBeenCalled();
    expect(db.collectionMocks.characters!.bulkWrite).not.toHaveBeenCalled();
  });

  it("rejects a nomination when votesAgainst >= votesFor and never seats a justice", async () => {
    const nomination = {
      _id: new ObjectId(),
      countryId: "US",
      seatNumber: 6,
      status: "active",
      nomineeMode: "character",
      nomineeCharacterId: new ObjectId(),
      nomineeNppId: null,
      nomineeName: "Rejected Nominee",
      nomineeParty: "12",
      votes: {},
      votingEndsOnTurn: 90,
    };
    db.collectionMocks.scotusNominations!.find.mockImplementation(
      (query: Record<string, unknown>) => {
        const orClause = (query?.$or as Array<{ votingEndsOnTurn?: Record<string, unknown> }>)?.[0]
          ?.votingEndsOnTurn;
        const isExpiredQuery = !!orClause && "$lte" in orClause;
        return { toArray: vi.fn().mockResolvedValue(isExpiredQuery ? [nomination] : []) } as never;
      }
    );

    const { computeCabinetNominationTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeCabinetNominationTally).mockResolvedValue({
      votesFor: 40,
      votesAgainst: 60,
      votesAbstain: 0,
    } as never);

    const { processScotusNominationLifecycle } = await import("./scotusNominationLifecycle");
    const result = await processScotusNominationLifecycle(new Date(0), db as unknown as Db);

    expect(result.rejected).toBe(1);
    expect(result.confirmed).toBe(0);
    expect(db.collectionMocks.supremeCourtSeats!.bulkWrite).not.toHaveBeenCalled();
    expect(bulkOps(db.collectionMocks.scotusNominations!.bulkWrite)).toContainEqual([
      { _id: nomination._id, status: "active" },
      expect.objectContaining({ $set: expect.objectContaining({ status: "rejected" }) }),
    ]);

    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    expect(sendCountryGameEvent).toHaveBeenCalledWith(
      "US",
      expect.objectContaining({ title: "Supreme Court Nomination Rejected" })
    );
  });

  it("publishes terminal court cards once and preloads optional portraits in two bounded reads", async () => {
    const nominations = [
      ...Array.from({ length: 3 }, (_, index) => ({
        _id: new ObjectId(),
        countryId: "US",
        seatNumber: index + 1,
        status: "active",
        nomineeMode: "character",
        nomineeCharacterId: new ObjectId(),
        nomineeNppId: null,
        nomineeName: `Character Nominee ${index + 1}`,
        nomineeParty: "12",
        votes: {},
        votingEndsOnTurn: 90,
      })),
      ...Array.from({ length: 3 }, (_, index) => ({
        _id: new ObjectId(),
        countryId: "US",
        seatNumber: index + 4,
        status: "active",
        nomineeMode: "npp",
        nomineeCharacterId: null,
        nomineeNppId: new ObjectId(),
        nomineeName: `NPP Nominee ${index + 4}`,
        nomineeParty: "12",
        votes: {},
        votingEndsOnTurn: 90,
      })),
    ];
    db.collectionMocks.scotusNominations!.find.mockImplementation(
      (query: Record<string, unknown>) => {
        const ends = (query?.$or as Array<{ votingEndsOnTurn?: Record<string, unknown> }>)?.[0]
          ?.votingEndsOnTurn;
        const isExpiredQuery = !!ends && "$lte" in ends;
        return { toArray: vi.fn().mockResolvedValue(isExpiredQuery ? nominations : []) } as never;
      }
    );
    const characters = nominations
      .filter((nom) => nom.nomineeCharacterId)
      .map((nom) => ({
        _id: nom.nomineeCharacterId!,
        avatarUrl: `https://cdn.example/${nom.seatNumber}.png`,
      }));
    const npps = nominations
      .filter((nom) => nom.nomineeNppId)
      .map((nom) => ({
        _id: nom.nomineeNppId!,
        avatarUrl: `https://cdn.example/${nom.seatNumber}.png`,
      }));
    db.collectionMocks.characters!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(characters),
    } as never);
    db.collectionMocks.npps!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(npps),
    } as never);

    const { computeCabinetNominationTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeCabinetNominationTally).mockResolvedValue({
      votesFor: 40,
      votesAgainst: 60,
      votesAbstain: 2,
    } as never);

    const { processScotusNominationLifecycle } = await import("./scotusNominationLifecycle");
    const result = await processScotusNominationLifecycle(new Date(0), db as unknown as Db);

    expect(result.rejected).toBe(6);
    expect(db.collectionMocks.characters!.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.npps!.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.characters!.find).toHaveBeenCalledWith(
      { _id: { $in: nominations.slice(0, 3).map((nom) => nom.nomineeCharacterId) } },
      { projection: { avatarUrl: 1, userId: 1, "policies.economic": 1, "policies.social": 1 } }
    );
    expect(db.collectionMocks.npps!.find).toHaveBeenCalledWith(
      { _id: { $in: nominations.slice(3).map((nom) => nom.nomineeNppId) } },
      { projection: { avatarUrl: 1, "policies.economic": 1, "policies.social": 1 } }
    );
    expect(db.collectionMocks.characters!.findOne).not.toHaveBeenCalledWith(expect.anything(), {
      projection: { avatarUrl: 1 },
    });
    expect(db.collectionMocks.npps!.findOne).not.toHaveBeenCalled();

    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    expect(sendCountryGameEvent).toHaveBeenCalledTimes(6);
    expect(sendCountryGameEvent).toHaveBeenCalledWith(
      "US",
      expect.objectContaining({
        title: "Supreme Court Nomination Rejected",
        description: expect.stringContaining("40–60"),
        cardVoteSplit: [
          expect.objectContaining({ votesFor: 40, votesAgainst: 60, votesAbstain: 2 }),
        ],
      })
    );
    for (const nomination of nominations) {
      const avatar = `https://cdn.example/${nomination.seatNumber}.png`;
      expect(sendCountryGameEvent).toHaveBeenCalledWith(
        "US",
        expect.objectContaining({
          description: expect.stringContaining(nomination.nomineeName),
          thumbnail: { url: avatar },
        })
      );
    }
  });

  it("aborts without publishing when a terminal batch no longer matches", async () => {
    const nomination = {
      _id: new ObjectId(),
      countryId: "US",
      seatNumber: 7,
      status: "active",
      nomineeMode: "character",
      nomineeCharacterId: new ObjectId(),
      nomineeNppId: null,
      nomineeName: "Racing Nominee",
      nomineeParty: "12",
      votes: {},
      votingEndsOnTurn: 90,
    };
    db.collectionMocks.scotusNominations!.find.mockImplementation(
      (query: Record<string, unknown>) => {
        const ends = (query?.$or as Array<{ votingEndsOnTurn?: Record<string, unknown> }>)?.[0]
          ?.votingEndsOnTurn;
        const isExpiredQuery = !!ends && "$lte" in ends;
        return { toArray: vi.fn().mockResolvedValue(isExpiredQuery ? [nomination] : []) } as never;
      }
    );
    db.collectionMocks.scotusNominations!.bulkWrite.mockResolvedValue({
      modifiedCount: 0,
      matchedCount: 0,
    } as never);
    const { computeCabinetNominationTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeCabinetNominationTally).mockResolvedValue({
      votesFor: 40,
      votesAgainst: 60,
      votesAbstain: 0,
    } as never);

    const { processScotusNominationLifecycle } = await import("./scotusNominationLifecycle");
    await expect(
      processScotusNominationLifecycle(new Date(0), db as unknown as Db)
    ).rejects.toThrow("Court nomination changed during resolution");
    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    expect(sendCountryGameEvent).not.toHaveBeenCalled();
  });
});
