import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { CentralBank, FomcMeeting, FomcSeat } from "@/lib/db/types/centralBank";

vi.mock("@/lib/centralBank/governance", () => ({
  isBankGovernmentControlledLive: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/lib/npp/generator", () => ({
  spawnTechnocratNpp: vi.fn(async () => ({ _id: new ObjectId(), name: "Caretaker Technocrat" })),
}));

vi.mock("@/lib/notifications", () => ({
  createNotifications: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/news", () => ({
  createSystemNewsPost: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/discordWebhooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/discordWebhooks")>();
  return { ...actual, sendMultiCountryGameEvent: vi.fn().mockResolvedValue(undefined) };
});

import { createNotifications } from "@/lib/notifications";
import { createSystemNewsPost } from "@/lib/news";
import { sendMultiCountryGameEvent } from "@/lib/discordWebhooks";
import { castFomcBallot, processFomcMeetings } from "./fomcMeetingTurn";

const CHAIR_NPP = new ObjectId();

function seat(overrides: Partial<FomcSeat> & { seatId: string }): FomcSeat {
  return {
    isChair: false,
    occupantType: "npp",
    characterId: null,
    characterName: "Sitting Governor",
    nppId: new ObjectId(),
    alignment: "hawk",
    appointedByPresidentId: null,
    appointedAtTurn: 0,
    termExpiresAtTurn: 900,
    ...overrides,
  };
}

/** A seat already sitting vacant (post-refresh shape: no term, no occupant). */
function vacantSeat(seatId: string): FomcSeat {
  return seat({
    seatId,
    occupantType: "vacant",
    characterName: null,
    nppId: null,
    termExpiresAtTurn: null,
  });
}

/** Extra collection rows the vacancy-signal path reads. */
interface DbExtras {
  /** Player characters holding the nominating executive office. */
  executives?: Array<{ userId: ObjectId; characterName: string }>;
  /** Active FOMC nominations before the Senate for the bank. */
  activeNominations?: Array<{ _id: ObjectId }>;
  fx?: { countryId: string; fxRegime: "peg" | "float" | "band"; capitalControls: boolean };
  commandEconomyEnabled?: boolean;
  marketizationLevel?: number;
}

function makeDb(bank: Partial<CentralBank> & { _id: string }, extras: DbExtras = {}) {
  const bankUpdateOne = vi.fn().mockResolvedValue({ modifiedCount: 1 });
  const collections: Record<string, unknown> = {
    gameConfig: {
      findOne: vi
        .fn()
        .mockResolvedValue({ commandEconomyEnabled: extras.commandEconomyEnabled ?? false }),
    },
    centralBanks: {
      find: () => ({ toArray: vi.fn().mockResolvedValue([bank]) }),
      findOne: vi.fn().mockResolvedValue(bank),
      updateOne: bankUpdateOne,
      bulkWrite: vi.fn().mockResolvedValue({}),
    },
    exchangeRates: {
      find: () => ({ toArray: vi.fn().mockResolvedValue(extras.fx ? [extras.fx] : []) }),
    },
    federalBudget: {
      find: () => ({
        toArray: vi
          .fn()
          .mockResolvedValue([
            { _id: "federal", economicFactors: { marketizationLevel: extras.marketizationLevel } },
          ]),
      }),
      findOne: vi.fn().mockResolvedValue({ economicFactors: { inflationRate: 3 } }),
    },
    macroMetrics: {
      findOne: vi.fn().mockResolvedValue({ economic: { gdpGrowth: { value: 2 } } }),
    },
    fomcNominations: {
      find: () => ({
        project: () => ({ toArray: vi.fn().mockResolvedValue(extras.activeNominations ?? []) }),
      }),
    },
    characters: {
      find: () => ({
        project: () => ({ toArray: vi.fn().mockResolvedValue(extras.executives ?? []) }),
      }),
    },
  };
  const db = {
    collection: vi.fn((name: string) => collections[name] ?? { findOne: vi.fn() }),
    _bankUpdateOne: bankUpdateOne,
  };
  return db;
}

function setOf(db: ReturnType<typeof makeDb>): Record<string, unknown> {
  const call = db._bankUpdateOne.mock.calls.at(-1)!;
  return (call[1] as { $set: Record<string, unknown> }).$set;
}

describe("processFomcMeetings — chair seat rollover", () => {
  beforeEach(() => vi.clearAllMocks());

  it("VACATES an expired chair seat (no technocrat) and hands it to the selection phase", async () => {
    const db = makeDb({
      _id: "DD",
      countryId: "DD",
      primeRate: 5,
      chairMode: "npp",
      chairNppId: CHAIR_NPP,
      chairTermExpiresAtTurn: 219,
      lastFomcMeetingTurn: 218,
      fomcTermStartedAtTurn: 192,
      fomcBoard: [
        seat({ seatId: "seat-1", isChair: true, nppId: CHAIR_NPP, termExpiresAtTurn: 219 }),
        seat({ seatId: "seat-2" }),
      ],
    });

    await processFomcMeetings(db as unknown as Db, 219, 1956, new Date());

    const $set = setOf(db);
    // The expired chair seat is now VACANT, not restocked with a technocrat NPP.
    const board = $set.fomcBoard as FomcSeat[];
    const chairSeat = board.find((s) => s.isChair)!;
    expect(chairSeat.occupantType).toBe("vacant");
    expect(chairSeat.nppId).toBeNull();
    expect(chairSeat.characterId).toBeNull();
    // The single-chair mirror carries no fabricated NPP, and the seat carries no
    // fresh term — so processCentralBankChairSelection (later in the turn) sees
    // the vacancy and opens nominations for a presidential pick.
    expect($set.chairNppId).toBeNull();
    expect($set.chairCharacterId).toBeNull();
    expect($set.chairTermExpiresAtTurn).toBeNull();
    expect($set.vacancyAwaitingAutomaticSelection).toBe(true);
  });

  it("does not re-flag a vacancy while a player chair offer is already pending", async () => {
    const pendingId = new ObjectId();
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      chairMode: "npp",
      chairNppId: CHAIR_NPP,
      chairTermExpiresAtTurn: null,
      chairSelectionPending: {
        characterId: pendingId,
        characterName: "Poppy",
        pool: "political",
        proposedAt: new Date(),
        proposedAtTurn: 258,
        appointedByExecutiveId: null,
        declinedCharacterIds: [],
      },
      lastFomcMeetingTurn: 218,
      fomcTermStartedAtTurn: 192,
      fomcBoard: [
        seat({ seatId: "seat-1", isChair: true, nppId: CHAIR_NPP, termExpiresAtTurn: 219 }),
        seat({ seatId: "seat-2" }),
      ],
    });

    await processFomcMeetings(db as unknown as Db, 219, 1956, new Date());

    const $set = setOf(db);
    expect($set.vacancyAwaitingAutomaticSelection).toBe(false);
    expect($set.chairSelectionPending).toBeUndefined();
  });

  it("leaves the chair term alone when a non-chair seat rolls over", async () => {
    const db = makeDb({
      _id: "DD",
      countryId: "DD",
      primeRate: 5,
      chairMode: "npp",
      chairNppId: CHAIR_NPP,
      chairTermExpiresAtTurn: 400,
      lastFomcMeetingTurn: 218,
      fomcTermStartedAtTurn: 192,
      fomcBoard: [
        seat({ seatId: "seat-1", isChair: true, nppId: CHAIR_NPP, termExpiresAtTurn: 400 }),
        seat({ seatId: "seat-2", termExpiresAtTurn: 219 }),
      ],
    });

    await processFomcMeetings(db as unknown as Db, 219, 1956, new Date());

    const $set = setOf(db);
    expect($set.chairTermExpiresAtTurn).toBe(400);
    expect($set.vacancyAwaitingAutomaticSelection).toBeUndefined();
  });

  it("mirrors a player chair as character mode when another seat rolls over", async () => {
    const playerId = new ObjectId();
    const db = makeDb({
      _id: "DD",
      countryId: "DD",
      primeRate: 5,
      chairMode: "character",
      chairCharacterId: playerId,
      chairCharacterName: "Erich Lindner",
      chairTermExpiresAtTurn: 400,
      lastFomcMeetingTurn: 218,
      fomcTermStartedAtTurn: 192,
      fomcBoard: [
        seat({
          seatId: "seat-1",
          isChair: true,
          occupantType: "player",
          characterId: playerId,
          characterName: "Erich Lindner",
          nppId: null,
          termExpiresAtTurn: 400,
        }),
        seat({ seatId: "seat-2", termExpiresAtTurn: 219 }),
      ],
    });

    await processFomcMeetings(db as unknown as Db, 219, 1956, new Date());

    const $set = setOf(db);
    // Stamping "npp" here demoted a sitting player chair on every unrelated
    // seat rotation.
    expect($set.chairMode).toBe("character");
    expect($set.chairCharacterId).toEqual(playerId);
    expect($set.chairNppId).toBeNull();
  });

  it("clears a stale player chairCharacterId when a technocrat takes the seat", async () => {
    const ghostId = new ObjectId();
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      chairMode: "npp",
      // Prod shape: a player left behind in the mirror while an NPP chairs.
      chairCharacterId: ghostId,
      chairCharacterName: "Poppy",
      chairTermExpiresAtTurn: 219,
      lastFomcMeetingTurn: 218,
      fomcTermStartedAtTurn: 192,
      fomcBoard: [
        seat({ seatId: "seat-1", isChair: true, nppId: CHAIR_NPP, termExpiresAtTurn: 219 }),
      ],
    });

    await processFomcMeetings(db as unknown as Db, 219, 1956, new Date());

    const $set = setOf(db);
    expect($set.chairCharacterId).toBeNull();
    expect($set.chairCharacterName).toBeNull();
  });
});

// ── Vacancy signal (ticket #1238) ─────────────────────────────────────────────
//
// The #1195 rework leaves expired seats vacant for a presidential nomination +
// Senate confirmation. The first vacancy (and a throttled reminder while it
// stands) should notify the nominating executive and post news. Prod shape at
// the time of the ticket: player chair + six governors whose terms all lapse on
// one turn. The seated chair can still carry a motion on its own.

describe("processFomcMeetings — vacancy signal (ticket #1238)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("notifies the nominating executive and posts news when governor seats fall vacant", async () => {
    const presidentUserId = new ObjectId();
    const db = makeDb(
      {
        _id: "US",
        countryId: "US",
        primeRate: 5,
        lastFomcMeetingTurn: 450,
        fomcTermStartedAtTurn: 384,
        fomcBoard: [
          playerChairSeat(),
          seat({ seatId: "seat-2", termExpiresAtTurn: 458 }),
          seat({ seatId: "seat-3", termExpiresAtTurn: 458 }),
          seat({ seatId: "seat-4", termExpiresAtTurn: 458 }),
          seat({ seatId: "seat-5", termExpiresAtTurn: 458 }),
          seat({ seatId: "seat-6", termExpiresAtTurn: 458 }),
          seat({ seatId: "seat-7", termExpiresAtTurn: 458 }),
        ],
      },
      { executives: [{ userId: presidentUserId, characterName: "Lyndon B. Johnson" }] }
    );

    await processFomcMeetings(db as unknown as Db, 458, 1962, new Date());

    const $set = setOf(db);
    expect($set.lastFomcVacancyNoticeAtTurn).toBe(458);
    expect(createNotifications).toHaveBeenCalledTimes(1);
    const inputs = vi.mocked(createNotifications).mock.calls[0][0];
    expect(inputs).toHaveLength(1);
    expect(inputs[0].userId).toEqual(presidentUserId);
    expect(inputs[0].message).toContain("vacant");
    expect(inputs[0].message).not.toContain("cannot carry");
    expect(createSystemNewsPost).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(createSystemNewsPost).mock.calls[0][0])).toContain(
      "The board can still carry motions"
    );
    expect(String(vi.mocked(createSystemNewsPost).mock.calls[0][1])).toBe("executive");
  });

  it("does not repeat the notice within the reminder interval", async () => {
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 460,
      fomcTermStartedAtTurn: 384,
      lastFomcVacancyNoticeAtTurn: 460,
      fomcBoard: [
        playerChairSeat(),
        ...["seat-2", "seat-3", "seat-4", "seat-5", "seat-6", "seat-7"].map(vacantSeat),
      ],
    });

    await processFomcMeetings(db as unknown as Db, 470, 1962, new Date());

    const $set = setOf(db);
    expect($set.lastFomcVacancyNoticeAtTurn).toBeUndefined();
    expect(createNotifications).not.toHaveBeenCalled();
    expect(createSystemNewsPost).not.toHaveBeenCalled();
  });

  it("re-reminds once the reminder interval has passed", async () => {
    const presidentUserId = new ObjectId();
    const db = makeDb(
      {
        _id: "US",
        countryId: "US",
        primeRate: 5,
        lastFomcMeetingTurn: 500,
        fomcTermStartedAtTurn: 384,
        lastFomcVacancyNoticeAtTurn: 460,
        fomcBoard: [
          playerChairSeat(),
          ...["seat-2", "seat-3", "seat-4", "seat-5", "seat-6", "seat-7"].map(vacantSeat),
        ],
      },
      { executives: [{ userId: presidentUserId, characterName: "Lyndon B. Johnson" }] }
    );

    await processFomcMeetings(db as unknown as Db, 460 + 48, 1962, new Date());

    const $set = setOf(db);
    expect($set.lastFomcVacancyNoticeAtTurn).toBe(508);
    expect(createNotifications).toHaveBeenCalledTimes(1);
    expect(createSystemNewsPost).toHaveBeenCalledTimes(1);
  });

  it("waits while a nomination is already before the Senate", async () => {
    const db = makeDb(
      {
        _id: "US",
        countryId: "US",
        primeRate: 5,
        lastFomcMeetingTurn: 500,
        fomcTermStartedAtTurn: 384,
        // Notice is stale (way past the interval), so only the active
        // nomination keeps it quiet.
        lastFomcVacancyNoticeAtTurn: 400,
        fomcBoard: [
          playerChairSeat(),
          ...["seat-2", "seat-3", "seat-4", "seat-5", "seat-6", "seat-7"].map(vacantSeat),
        ],
      },
      { activeNominations: [{ _id: new ObjectId() }] }
    );

    await processFomcMeetings(db as unknown as Db, 508, 1962, new Date());

    const $set = setOf(db);
    expect($set.lastFomcVacancyNoticeAtTurn).toBeUndefined();
    expect(createNotifications).not.toHaveBeenCalled();
    expect(createSystemNewsPost).not.toHaveBeenCalled();
  });

  it("skips non-committee banks entirely", async () => {
    const db = makeDb({
      _id: "DD",
      countryId: "DD",
      primeRate: 5,
      lastFomcMeetingTurn: 218,
      fomcTermStartedAtTurn: 192,
      fomcBoard: [
        seat({ seatId: "seat-1", isChair: true, nppId: CHAIR_NPP, termExpiresAtTurn: 400 }),
        seat({ seatId: "seat-2", termExpiresAtTurn: 219 }),
      ],
    });

    await processFomcMeetings(db as unknown as Db, 219, 1956, new Date());

    const $set = setOf(db);
    expect($set.lastFomcVacancyNoticeAtTurn).toBeUndefined();
    expect(createNotifications).not.toHaveBeenCalled();
    expect(createSystemNewsPost).not.toHaveBeenCalled();
  });

  it("still posts news when no player executive holds the nominating office", async () => {
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 450,
      fomcTermStartedAtTurn: 384,
      fomcBoard: [playerChairSeat(), seat({ seatId: "seat-2", termExpiresAtTurn: 458 })],
    });

    await processFomcMeetings(db as unknown as Db, 458, 1962, new Date());

    const $set = setOf(db);
    expect($set.lastFomcVacancyNoticeAtTurn).toBe(458);
    // No executive to notify; the news post still tells the world.
    expect(createNotifications).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createNotifications).mock.calls[0][0]).toHaveLength(0);
    expect(createSystemNewsPost).toHaveBeenCalledTimes(1);
  });
});

// ── Meeting open / resolve (ticket #1211) ─────────────────────────────────────
//
// A board of 6 NPP seats + 1 player seat (the seeded US shape). NPP seats
// auto-vote at open, so their 6 agreeing ballots already clear the
// full-board majority of 4 — but the player seat must still get the
// documented 24-turn vote window instead of the meeting silently opening and
// resolving inside the same turn.

const PLAYER_ID = new ObjectId();

function playerChairSeat(): FomcSeat {
  return seat({
    seatId: "seat-1",
    isChair: true,
    occupantType: "player",
    characterId: PLAYER_ID,
    characterName: "Poppy",
    nppId: null,
  });
}

function usBoard(): FomcSeat[] {
  return [
    playerChairSeat(),
    seat({ seatId: "seat-2" }),
    seat({ seatId: "seat-3" }),
    seat({ seatId: "seat-4" }),
    seat({ seatId: "seat-5" }),
    seat({ seatId: "seat-6" }),
    seat({ seatId: "seat-7" }),
  ];
}

/** A voting meeting opened at `openedTurn` with all 6 NPP seats agreeing. */
function nppMajorityMeeting(openedTurn: number): FomcMeeting {
  return {
    meetingId: new ObjectId().toHexString(),
    openedAtTurn: openedTurn,
    openedAt: new Date(),
    motion: "hike",
    proposedDelta: 0.25,
    status: "voting",
    ballots: ["seat-2", "seat-3", "seat-4", "seat-5", "seat-6", "seat-7"].map((seatId) => ({
      seatId,
      vote: "hike" as const,
      auto: true,
      castAt: new Date(),
    })),
    playerVoteDeadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
    resolvesOnTurn: openedTurn + 24,
  };
}

describe("processFomcMeetings — player vote window", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps a passed-by-NPP meeting open for the player ballot instead of resolving it at open", async () => {
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 100,
      fomcTermStartedAtTurn: 100,
      fomcBoard: usBoard(),
    });

    const result = await processFomcMeetings(db as unknown as Db, 108, 1956, new Date());

    const $set = setOf(db);
    const meeting = $set.activeFomcMeeting as FomcMeeting;
    expect(meeting).toBeTruthy();
    expect(meeting.status).toBe("voting");
    // The 6 NPP seats have voted (and, sharing one macro context and one hawk
    // alignment, all agree with the chair's motion), enough for the 4-of-7
    // seated-governor majority.
    // The opening turn stays open so players can see and ballot on the motion.
    expect(meeting.ballots).toHaveLength(6);
    expect(meeting.ballots.every((b) => b.vote === meeting.motion)).toBe(true);
    expect(meeting.resolvesOnTurn).toBe(108 + 24);
    expect($set.fomcMeetingHistory).toBeUndefined();
    expect($set.primeRate).toBeUndefined();
    expect($set.lastFomcMeetingTurn).toBe(108);
    expect(result.meetingsOpened).toBe(1);
    expect(result.meetingsResolved).toBe(0);
    expect(result.ratesChanged).toBe(0);
  });

  it("force-resolves at the deadline with the no-show player seat abstaining", async () => {
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 108,
      fomcTermStartedAtTurn: 100,
      activeFomcMeeting: nppMajorityMeeting(108),
      fomcBoard: usBoard(),
    });

    const result = await processFomcMeetings(db as unknown as Db, 132, 1956, new Date());

    const $set = setOf(db);
    expect($set.activeFomcMeeting).toBeNull();
    const history = $set.fomcMeetingHistory as FomcMeeting[];
    expect(history).toHaveLength(1);
    expect(history[0].status).toBe("resolved");
    expect(history[0].result).toBe("passed");
    expect(history[0].resolvedAtTurn).toBe(132);
    // No-show player seat cast no ballot: 6 for / 0 against / 1 abstain.
    expect(history[0].ballots).toHaveLength(6);
    expect($set.primeRate).toBe(5.25);
    expect(result.meetingsResolved).toBe(1);
    expect(result.ratesChanged).toBe(1);
    // A rate moved by the meeting must reach the country channel, not just the audit log.
    expect(sendMultiCountryGameEvent).toHaveBeenCalledWith(
      ["US"],
      expect.objectContaining({ title: expect.stringContaining("Rate Hike") })
    );
  });

  it("persists an irreversible NPP majority on the next turn without a player ballot", async () => {
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 108,
      fomcTermStartedAtTurn: 100,
      activeFomcMeeting: nppMajorityMeeting(108),
      fomcBoard: usBoard(),
    });
    const result = await processFomcMeetings(db as unknown as Db, 109, 1956, new Date());
    const $set = setOf(db);
    expect($set.activeFomcMeeting).toBeNull();
    expect($set.fomcMeetingHistory).toEqual([
      expect.objectContaining({ result: "passed", resolvedAtTurn: 109 }),
    ]);
    expect($set.primeRate).toBe(5.25);
    expect(result).toMatchObject({ meetingsResolved: 1, ratesChanged: 1, meetingsOpened: 0 });
  });

  it("does NOT resolve a meeting on the turn it opens, even on an all-NPP board (#1211)", async () => {
    // A meeting must never open and resolve inside one turn phase: the chair and
    // members have to see the motion before it carries. Even an all-NPP board —
    // whose auto ballots alone decide the tally at open — leaves the meeting open
    // on its opening turn, then resolves once the next turn begins.
    const db = makeDb({
      _id: "JP",
      countryId: "JP",
      primeRate: 5,
      lastFomcMeetingTurn: 100,
      fomcTermStartedAtTurn: 100,
      fomcBoard: [
        seat({ seatId: "seat-1", isChair: true, nppId: CHAIR_NPP }),
        seat({ seatId: "seat-2" }),
        seat({ seatId: "seat-3" }),
        seat({ seatId: "seat-4" }),
        seat({ seatId: "seat-5" }),
        seat({ seatId: "seat-6" }),
        seat({ seatId: "seat-7" }),
      ],
    });

    const result = await processFomcMeetings(db as unknown as Db, 108, 1956, new Date());

    const $set = setOf(db);
    const meeting = $set.activeFomcMeeting as FomcMeeting;
    expect(meeting).toBeTruthy();
    expect(meeting.status).toBe("voting");
    expect(meeting.openedAtTurn).toBe(108);
    expect(meeting.resolvesOnTurn).toBe(108 + 24);
    // Auto seats have cast, but nothing is resolved this turn.
    expect(meeting.ballots).toHaveLength(7);
    expect($set.fomcMeetingHistory).toBeUndefined();
    expect($set.primeRate).toBeUndefined();
    expect($set.lastFomcMeetingTurn).toBe(108);
    expect(result.meetingsOpened).toBe(1);
    expect(result.meetingsResolved).toBe(0);
    expect(result.ratesChanged).toBe(0);
  });

  it("resolves the all-NPP meeting at its deadline on a later turn", async () => {
    const db = makeDb({
      _id: "JP",
      countryId: "JP",
      primeRate: 5,
      lastFomcMeetingTurn: 108,
      fomcTermStartedAtTurn: 100,
      activeFomcMeeting: nppMajorityMeeting(108),
      fomcBoard: [
        seat({ seatId: "seat-1", isChair: true, nppId: CHAIR_NPP }),
        seat({ seatId: "seat-2" }),
        seat({ seatId: "seat-3" }),
        seat({ seatId: "seat-4" }),
        seat({ seatId: "seat-5" }),
        seat({ seatId: "seat-6" }),
        seat({ seatId: "seat-7" }),
      ],
    });

    const result = await processFomcMeetings(db as unknown as Db, 132, 1956, new Date());

    const $set = setOf(db);
    expect($set.activeFomcMeeting).toBeNull();
    const history = $set.fomcMeetingHistory as FomcMeeting[];
    expect(history).toHaveLength(1);
    expect(history[0].status).toBe("resolved");
    expect(result.meetingsResolved).toBe(1);
  });
});

describe("processFomcMeetings — dead board (ticket #1238 follow-up)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not open a meeting when the board cannot carry a motion", async () => {
    // A board with no seated governors is dead. Cadence pauses until a
    // governor is confirmed instead of opening a meeting with no voters.
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 100,
      fomcTermStartedAtTurn: 100,
      fomcBoard: ["seat-1", "seat-2", "seat-3", "seat-4", "seat-5", "seat-6", "seat-7"].map(
        vacantSeat
      ),
    });

    const result = await processFomcMeetings(db as unknown as Db, 108, 1956, new Date());

    const $set = setOf(db);
    expect($set.activeFomcMeeting).toBeUndefined();
    expect($set.lastFomcMeetingTurn).toBeUndefined();
    expect(result.meetingsOpened).toBe(0);
    expect(result.meetingsResolved).toBe(0);
  });

  it("still resolves an already-open meeting on a board that later decays", async () => {
    // A meeting opened while the board could carry a motion must resolve at its
    // deadline even if seats lapse while it is open — turns never pause.
    const openMeeting: FomcMeeting = {
      meetingId: new ObjectId().toHexString(),
      openedAtTurn: 100,
      openedAt: new Date(),
      motion: "cut",
      proposedDelta: -0.25,
      status: "voting",
      // The motion was carried by the NPP governors seated at open (seats
      // 2-5); the four agreeing ballots clear the majority of seated governors.
      ballots: ["seat-2", "seat-3", "seat-4", "seat-5"].map((seatId) => ({
        seatId,
        vote: "cut" as const,
        auto: true,
        castAt: new Date(),
      })),
      playerVoteDeadline: new Date(Date.now() + 60_000),
      resolvesOnTurn: 110,
    };

    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 100,
      fomcTermStartedAtTurn: 100,
      activeFomcMeeting: openMeeting,
      // The rest of the board lapsed while the meeting was open; the 4 seated
      // members already carried the motion, and it must still resolve.
      fomcBoard: [
        playerChairSeat(),
        seat({ seatId: "seat-2" }),
        seat({ seatId: "seat-3" }),
        seat({ seatId: "seat-4" }),
        seat({ seatId: "seat-5" }),
        ...["seat-6", "seat-7"].map(vacantSeat),
      ],
    });

    const result = await processFomcMeetings(db as unknown as Db, 110, 1956, new Date());

    const $set = setOf(db);
    expect($set.activeFomcMeeting).toBeNull();
    const history = $set.fomcMeetingHistory as FomcMeeting[];
    expect(history).toHaveLength(1);
    expect(history[0].status).toBe("resolved");
    expect(history[0].result).toBe("passed");
    expect(result.meetingsResolved).toBe(1);
  });

  it("opens meetings again once confirmations restore a working board", async () => {
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 100,
      fomcTermStartedAtTurn: 100,
      fomcBoard: [
        playerChairSeat(),
        seat({ seatId: "seat-2" }),
        seat({ seatId: "seat-3" }),
        seat({ seatId: "seat-4" }),
        ...["seat-5", "seat-6", "seat-7"].map(vacantSeat),
      ],
    });

    const result = await processFomcMeetings(db as unknown as Db, 108, 1956, new Date());

    // The seated governors can carry motions despite the vacant seats.
    const $set = setOf(db);
    const meeting = $set.activeFomcMeeting as FomcMeeting;
    expect(meeting).toBeTruthy();
    expect(meeting.status).toBe("voting");
    expect(result.meetingsOpened).toBe(1);
  });
});

describe("castFomcBallot — live player votes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("resolves a decided meeting the moment the last pending player seat ballots", async () => {
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 108,
      fomcTermStartedAtTurn: 100,
      activeFomcMeeting: nppMajorityMeeting(108),
      fomcBoard: usBoard(),
    });

    const outcome = await castFomcBallot(
      db as unknown as Db,
      "US",
      PLAYER_ID,
      "cut",
      109,
      new Date()
    );

    expect(outcome).toEqual({ ok: true, resolved: true, motion: "hike", moved: true });
    const $set = setOf(db);
    expect($set.activeFomcMeeting).toBeNull();
    const history = $set.fomcMeetingHistory as FomcMeeting[];
    expect(history).toHaveLength(1);
    // The dissenting player ballot is recorded even though the NPP block
    // already carried the motion.
    const playerBallot = history[0].ballots.find((b) => b.seatId === "seat-1");
    expect(playerBallot).toMatchObject({ vote: "cut", auto: false });
    expect($set.primeRate).toBe(5.25);
  });

  it("keeps the meeting open while another player seat still has a ballot pending", async () => {
    const secondPlayerId = new ObjectId();
    const board = usBoard();
    board.push(
      seat({
        seatId: "seat-8",
        occupantType: "player",
        characterId: secondPlayerId,
        characterName: "Other Player",
        nppId: null,
      })
    );
    const pendingMeeting = nppMajorityMeeting(108);
    pendingMeeting.ballots = pendingMeeting.ballots.map((ballot, index) => ({
      ...ballot,
      vote: index < 2 ? "hike" : "cut",
    }));
    const db = makeDb({
      _id: "US",
      countryId: "US",
      primeRate: 5,
      lastFomcMeetingTurn: 108,
      fomcTermStartedAtTurn: 100,
      activeFomcMeeting: pendingMeeting,
      fomcBoard: board,
    });

    const outcome = await castFomcBallot(
      db as unknown as Db,
      "US",
      PLAYER_ID,
      "hike",
      109,
      new Date()
    );

    expect(outcome).toEqual({ ok: true, resolved: false, motion: "hike", moved: false });
    const $set = setOf(db);
    const meeting = $set.activeFomcMeeting as FomcMeeting;
    expect(meeting.status).toBe("voting");
    expect(meeting.ballots).toHaveLength(7);
    expect(meeting.ballots.find((b) => b.seatId === "seat-1")).toMatchObject({
      vote: "hike",
      auto: false,
    });
    expect($set.fomcMeetingHistory).toBeUndefined();
    expect($set.primeRate).toBeUndefined();
  });
});

describe("current policy at committee execution", () => {
  it.each(["ballot", "turn"])(
    "%s preserves the vote but blocks a newly pegged currency",
    async (path) => {
      const db = makeDb(
        {
          _id: "US",
          countryId: "US",
          primeRate: 5,
          fomcTermStartedAtTurn: 100,
          lastFomcMeetingTurn: 108,
          activeFomcMeeting: nppMajorityMeeting(108),
          fomcBoard: usBoard(),
        },
        { fx: { countryId: "US", fxRegime: "peg", capitalControls: false } }
      );
      if (path === "ballot") {
        const result = await castFomcBallot(
          db as unknown as Db,
          "US",
          PLAYER_ID,
          "hike",
          109,
          new Date(),
          1960
        );
        expect(result).toMatchObject({ ok: true, resolved: true, moved: false });
      } else {
        const result = await processFomcMeetings(db as unknown as Db, 132, 1960, new Date());
        expect(result).toMatchObject({ meetingsResolved: 1, ratesChanged: 0 });
      }
      const set = setOf(db);
      expect(set.primeRate).toBeUndefined();
      expect(set.rateHistory).toBeUndefined();
      expect(set.fomcMeetingHistory).toEqual([
        expect.objectContaining({
          result: "passed",
          executionOutcome: "blocked",
          executionBlockedReason: "fx-committed",
        }),
      ]);
    }
  );

  it.each(["ballot", "turn"])(
    "%s respects persisted command economy instead of the country schedule",
    async (path) => {
      const db = makeDb(
        {
          _id: "US",
          countryId: "US",
          primeRate: 5,
          fomcTermStartedAtTurn: 100,
          lastFomcMeetingTurn: 108,
          activeFomcMeeting: nppMajorityMeeting(108),
          fomcBoard: usBoard(),
        },
        { commandEconomyEnabled: true, marketizationLevel: 0 }
      );
      if (path === "ballot")
        await castFomcBallot(db as unknown as Db, "US", PLAYER_ID, "hike", 109, new Date(), 1960);
      else await processFomcMeetings(db as unknown as Db, 132, 1960, new Date());
      expect(setOf(db).primeRate).toBeUndefined();
      expect(setOf(db).fomcMeetingHistory).toEqual([
        expect.objectContaining({
          result: "passed",
          executionOutcome: "blocked",
          executionBlockedReason: "command-economy",
        }),
      ]);
    }
  );
});

// Formula/transport fixture; atomic monetary tests exercise the real settlement.
vi.mock("./withTurnValueSettlement", () => ({
  withTurnValueSettlement: async (
    db: unknown,
    _phase: string,
    _turn: number,
    work: (db: unknown) => unknown
  ) => work(db),
}));
