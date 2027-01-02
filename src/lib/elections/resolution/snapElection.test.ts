vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";

vi.mock("@/lib/analytics/officeTransitionAnalytics", () => ({
  captureOfficeTransition: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/discordWebhooks", () => ({
  sendCountryGameEvent: vi.fn().mockResolvedValue(undefined),
  DISCORD_COLORS: { govCollapsed: 0, govFormed: 0 },
}));
vi.mock("@/lib/turn/parliamentaryGovernment", async () => {
  const actual = await vi.importActual<typeof import("@/lib/turn/parliamentaryGovernment")>(
    "@/lib/turn/parliamentaryGovernment"
  );
  return {
    ...actual,
    resetParliamentaryGovernmentAfterElection: vi.fn().mockResolvedValue(undefined),
    unformGovernmentAndVacatePM: vi.fn().mockResolvedValue(undefined),
    failInProgressBills: vi.fn().mockResolvedValue(0),
  };
});

import { triggerSnapElection, SnapElectionError } from "./snapElection";

let db: MockDb;

function setupMocks(opts: {
  currentTurn: number;
  gameState?: {
    startingYear?: number;
    preset?: string;
    preIterationTurns?: number;
    preIteration?: { active?: boolean };
  };
  govDoc: {
    _id: string;
    countryId: string;
    status: string;
    pmCharacterId: unknown;
    snapElectionsUsed?: number;
    lastSnapElectionTurn?: number | null;
  };
  regions?: Array<{ _id: string }>;
  seats?: Array<{ state: string; totalSeats: number }>;
  priorElections?: Array<{
    state: string;
    electionType: string;
    cycle: number;
    totalSeats?: number;
  }>;
}) {
  db = createMockDb();
  // gameState
  db.collectionMocks["gameState"] = {
    ...db.collection("gameState"),
    findOne: vi.fn().mockResolvedValue({
      _id: "current",
      currentTurn: opts.currentTurn,
      ...opts.gameState,
    }),
  } as MockDb["collectionMocks"][string];

  // governmentFormations
  db.collectionMocks["governmentFormations"] = {
    ...db.collection("governmentFormations"),
    findOne: vi.fn().mockResolvedValue(opts.govDoc),
    updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    findOneAndUpdate: vi.fn().mockImplementation((_filter, update) => {
      if (
        _filter.lastSnapElectionTurn != null
          ? _filter.lastSnapElectionTurn !== opts.govDoc.lastSnapElectionTurn
          : opts.govDoc.lastSnapElectionTurn != null
      )
        return Promise.resolve(null);
      const previous = { ...opts.govDoc };
      Object.assign(opts.govDoc, update.$set);
      return Promise.resolve(previous);
    }),
  } as MockDb["collectionMocks"][string];

  // elections — find (to-cancel, returns ids), updateMany (cancel by _id),
  // find (prior elections for cycle inheritance), insertMany (spawn snaps).
  const cancelTargets = [{ _id: new ObjectId() }, { _id: new ObjectId() }];
  const toCancelCursor = {
    toArray: vi.fn().mockResolvedValue(cancelTargets),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
  const priorCursor = {
    toArray: vi.fn().mockResolvedValue(opts.priorElections ?? []),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
  db.collectionMocks["elections"] = {
    ...db.collection("elections"),
    updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    find: vi.fn().mockImplementation((query: Record<string, unknown>) => {
      const status = query?.status as { $in?: string[] } | undefined;
      const wantsActiveUpcoming =
        Array.isArray(status?.$in) &&
        status!.$in!.includes("active") &&
        status!.$in!.includes("upcoming");
      return wantsActiveUpcoming ? toCancelCursor : priorCursor;
    }),
    insertMany: vi.fn().mockResolvedValue({ insertedIds: {} }),
  } as MockDb["collectionMocks"][string];

  // electionCandidates — orphan-row cleanup target.
  db.collectionMocks["electionCandidates"] = {
    ...db.collection("electionCandidates"),
    updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
  } as MockDb["collectionMocks"][string];

  // bills
  db.collectionMocks["bills"] = {
    ...db.collection("bills"),
    updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
  } as MockDb["collectionMocks"][string];

  // states
  const regionsCursor = {
    toArray: vi.fn().mockResolvedValue(opts.regions ?? []),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
  db.collectionMocks["states"] = {
    ...db.collection("states"),
    find: vi.fn().mockReturnValue(regionsCursor),
  } as MockDb["collectionMocks"][string];

  // seats
  const seatsCursor = {
    toArray: vi.fn().mockResolvedValue((opts.seats ?? []).map((s) => ({ ...s }))),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
  db.collectionMocks["seats"] = {
    ...db.collection("seats"),
    find: vi.fn().mockReturnValue(seatsCursor),
  } as MockDb["collectionMocks"][string];
}

beforeEach(async () => {
  vi.clearAllMocks();
  const { getDb } = await import("@/lib/mongodb");
  setupMocks({
    currentTurn: 100,
    govDoc: {
      _id: "JP",
      countryId: "JP",
      status: "formed",
      pmCharacterId: new ObjectId(),
      snapElectionsUsed: 0,
      lastSnapElectionTurn: null,
    },
    regions: [{ _id: "tokyo" }, { _id: "osaka" }],
    seats: [
      { state: "tokyo", totalSeats: 25 },
      { state: "osaka", totalSeats: 19 },
    ],
  });
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
});

describe("triggerSnapElection", () => {
  it("serializes concurrent starts and preserves the live batch on a later retry", async () => {
    const memory = createInMemoryDb();
    memory.seed("gameState", [
      { _id: "current", currentTurn: 100, preset: "1991-default", startingYear: 1991 },
    ]);
    memory.seed("governmentFormations", [
      {
        _id: "UK",
        countryId: "UK",
        status: "pending",
        pmCharacterId: null,
        lastSnapElectionTurn: null,
        snapElectionsUsed: 0,
      },
    ]);
    memory.seed("states", [
      { _id: "R1", countryId: "UK" },
      { _id: "R2", countryId: "UK" },
    ]);
    memory.seed("seats", [
      { _id: "s1", state: "R1", countryId: "UK", electionType: "commons", totalSeats: 41 },
      { _id: "s2", state: "R2", countryId: "UK", electionType: "commons", totalSeats: 53 },
    ]);
    const database = memory as unknown as Db;
    const options = { reason: "auto-snap" as const, bypassLimits: true };
    const starts = await Promise.all(
      [1, 2].map(() => triggerSnapElection(database, "UK", new Date("2026-10-29"), options))
    );
    expect(starts.map((r) => r.electionsSpawned).sort()).toEqual([0, 2]);
    const races = await database.collection("elections").find({}).sort({ _id: 1 }).toArray();
    expect(races).toHaveLength(2);
    expect(races.map((r) => r.totalSeats)).toEqual([41, 53]);
    const candidate = {
      _id: new ObjectId(),
      electionId: races[0]._id,
      status: "active",
      votes: 123,
    };
    await database.collection("electionCandidates").insertOne(candidate);
    const government = await database.collection("governmentFormations").findOne({});
    await database.collection("gameState").updateOne({}, { $set: { currentTurn: 101 } });
    const retry = await triggerSnapElection(database, "UK", new Date("2026-10-30"), options);
    expect(retry.electionsSpawned).toBe(0);
    expect(await database.collection("elections").find({}).sort({ _id: 1 }).toArray()).toEqual(
      races
    );
    expect(await database.collection("electionCandidates").findOne({ _id: candidate._id })).toEqual(
      candidate
    );
    expect(await database.collection("governmentFormations").findOne({})).toEqual(government);
  });
  it.each(["pm-trigger", "admin", "regime-change"] as const)(
    "preserves %s announcements",
    async (reason) => {
      db.collectionMocks.elections.findOne.mockResolvedValue(null);
      const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
      await triggerSnapElection(db as unknown as Db, "JP", new Date("2026-10-27"), {
        reason,
        bypassLimits: true,
      });
      expect(sendCountryGameEvent).toHaveBeenCalledTimes(1);
    }
  );
  it.each(["UK", "JP", "DE"] as const)(
    "announces %s vacancy snap start once across hourly visits, then announces a new start",
    async (countryId) => {
      setupMocks({
        currentTurn: 100,
        govDoc: {
          _id: countryId,
          countryId,
          status: "pending",
          pmCharacterId: null,
          lastSnapElectionTurn: null,
        },
        regions: [{ _id: "test" }],
      });
      let hasLiveSnap = false;
      db.collectionMocks.elections.findOne.mockImplementation(async () =>
        hasLiveSnap ? { _id: new ObjectId() } : null
      );
      db.collectionMocks.elections.insertMany.mockImplementation(async () => {
        hasLiveSnap = true;
        return { insertedIds: {} };
      });
      const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
      await triggerSnapElection(db as unknown as Db, countryId, new Date("2026-10-27"), {
        reason: "auto-snap",
        bypassLimits: true,
      });
      db.collectionMocks.gameState.findOne.mockResolvedValue({ _id: "current", currentTurn: 101 });
      await triggerSnapElection(db as unknown as Db, countryId, new Date("2026-10-28"), {
        reason: "auto-snap",
        bypassLimits: true,
      });
      expect(sendCountryGameEvent).toHaveBeenCalledTimes(1);
      expect(db.collectionMocks.elections.insertMany).toHaveBeenCalledTimes(1);
      const { unformGovernmentAndVacatePM, resetParliamentaryGovernmentAfterElection } =
        await import("@/lib/turn/parliamentaryGovernment");
      expect(unformGovernmentAndVacatePM).toHaveBeenCalledTimes(1);
      expect(resetParliamentaryGovernmentAfterElection).toHaveBeenCalledTimes(1);

      // Completion removes the live snap. A later vacancy can announce its own start.
      hasLiveSnap = false;
      db.collectionMocks.gameState.findOne.mockResolvedValue({ _id: "current", currentTurn: 300 });
      await triggerSnapElection(db as unknown as Db, countryId, new Date("2026-11-01"), {
        reason: "auto-snap",
        bypassLimits: true,
      });
      expect(sendCountryGameEvent).toHaveBeenCalledTimes(2);
    }
  );

  it("announces only once when concurrent vacancy starts both read no live election", async () => {
    db.collectionMocks.elections.findOne.mockResolvedValue(null);
    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    await Promise.all(
      [1, 2].map(() =>
        triggerSnapElection(db as unknown as Db, "JP", new Date("2026-10-27"), {
          reason: "auto-snap",
          bypassLimits: true,
        })
      )
    );
    expect(sendCountryGameEvent).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.elections.insertMany).toHaveBeenCalledTimes(1);
  });

  it("does not resend an announcement for a snap already running before a restart", async () => {
    db.collectionMocks.elections.findOne.mockResolvedValue({ _id: new ObjectId() });
    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    await triggerSnapElection(db as unknown as Db, "JP", new Date("2026-10-27"), {
      reason: "auto-snap",
      bypassLimits: true,
    });
    expect(sendCountryGameEvent).not.toHaveBeenCalled();
    expect(db.collectionMocks.elections.insertMany).not.toHaveBeenCalled();
    expect(db.collectionMocks.elections.updateMany).not.toHaveBeenCalled();
    expect(db.collectionMocks.governmentFormations.updateOne).not.toHaveBeenCalled();
    const { unformGovernmentAndVacatePM, failInProgressBills } =
      await import("@/lib/turn/parliamentaryGovernment");
    expect(unformGovernmentAndVacatePM).not.toHaveBeenCalled();
    expect(failInProgressBills).not.toHaveBeenCalled();
  });

  it("leaves all election and government data untouched when another start wins the claim", async () => {
    db.collectionMocks.governmentFormations.findOneAndUpdate.mockResolvedValue(null);
    const result = await triggerSnapElection(db as unknown as Db, "JP", new Date(), {
      reason: "auto-snap",
      bypassLimits: true,
    });
    expect(result.electionsSpawned).toBe(0);
    expect(db.collectionMocks.elections.insertMany).not.toHaveBeenCalled();
    expect(db.collectionMocks.elections.updateMany).not.toHaveBeenCalled();
    const { unformGovernmentAndVacatePM } = await import("@/lib/turn/parliamentaryGovernment");
    expect(unformGovernmentAndVacatePM).not.toHaveBeenCalled();
  });

  it.each(["UK", "JP", "DE"] as const)(
    "keeps %s to one batch through 48 hourly retries",
    async (countryId) => {
      setupMocks({
        currentTurn: 100,
        govDoc: { _id: countryId, countryId, status: "pending", pmCharacterId: null },
        regions: [{ _id: "R1" }, { _id: "R2" }],
      });
      let live = false;
      db.collectionMocks.elections.findOne.mockImplementation(async () =>
        live ? { _id: new ObjectId() } : null
      );
      db.collectionMocks.elections.insertMany.mockImplementation(async () => {
        live = true;
        return { insertedIds: {} };
      });
      for (let turn = 100; turn < 148; turn++) {
        db.collectionMocks.gameState.findOne.mockResolvedValue({
          _id: "current",
          currentTurn: turn,
        });
        const result = await triggerSnapElection(
          db as unknown as Db,
          countryId,
          new Date("2026-10-29"),
          { reason: "auto-snap", bypassLimits: true }
        );
        expect(result.electionsSpawned).toBe(turn === 100 ? 2 : 0);
      }
      expect(db.collectionMocks.elections.insertMany).toHaveBeenCalledTimes(1);
      const { unformGovernmentAndVacatePM } = await import("@/lib/turn/parliamentaryGovernment");
      expect(unformGovernmentAndVacatePM).toHaveBeenCalledTimes(1);
    }
  );

  it("can retry a failed pre-spawn start on a later turn", async () => {
    db.collectionMocks.elections.insertMany.mockRejectedValueOnce(new Error("temporary failure"));
    const opts = { reason: "auto-snap" as const, bypassLimits: true };
    await expect(triggerSnapElection(db as unknown as Db, "JP", new Date(), opts)).rejects.toThrow(
      "temporary failure"
    );
    const sameTurn = await triggerSnapElection(db as unknown as Db, "JP", new Date(), opts);
    expect(sameTurn.electionsSpawned).toBe(0);
    db.collectionMocks.gameState.findOne.mockResolvedValue({ _id: "current", currentTurn: 101 });
    const retry = await triggerSnapElection(db as unknown as Db, "JP", new Date(), opts);
    expect(retry.electionsSpawned).toBe(2);
  });
  it("spawns snap_shugiin elections and increments counters for JP", async () => {
    const result = await triggerSnapElection(db as unknown as Db, "JP", new Date(), {
      reason: "pm-trigger",
    });

    expect(result.electionsSpawned).toBe(2);
    expect(result.snapElectionType).toBe("snap_shugiin");
    expect(result.snapElectionsUsed).toBe(1);
    expect(result.snapElectionsRemaining).toBe(1);

    const insertCall = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0];
    expect(insertCall).toHaveLength(2);
    expect(insertCall[0].electionType).toBe("snap_shugiin");
    expect(insertCall[0].countryId).toBe("JP");
    expect(insertCall[0].cycle).toBe(1);

    const govUpdate = db.collectionMocks["governmentFormations"]!.updateOne.mock.calls[0];
    expect(govUpdate[1].$set.snapElectionsUsed).toBe(1);
    expect(govUpdate[1].$set.lastSnapElectionTurn).toBe(100);
  });

  it("freezes the approved mixed Shugiin rules and statutory capacity on new snap races", async () => {
    const regions = ["HOK", "TOH", "KAN", "CHU", "KNS", "CGK", "SHI", "KYU"].map((_id) => ({
      _id,
    }));
    setupMocks({
      currentTurn: 100,
      gameState: { preset: "1991-default" },
      govDoc: {
        _id: "JP",
        countryId: "JP",
        status: "formed",
        pmCharacterId: new ObjectId(),
      },
      regions,
      seats: regions.map(({ _id }) => ({ state: _id, totalSeats: 64 })),
    });
    db.collectionMocks["countryGameStates"] = {
      ...db.collection("countryGameStates"),
      findOne: vi.fn().mockResolvedValue({
        _id: "JP",
        jpShugiinElectoralMandate: {
          law: "mixed-1994-v1",
          passedTurn: 88,
          billId: "bill-1994-reform",
        },
      }),
    } as MockDb["collectionMocks"][string];

    await triggerSnapElection(db as unknown as Db, "JP", new Date(), { reason: "pm-trigger" });

    const inserted = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0] as Array<{
      state: string;
      totalSeats: number;
      allocationMethod?: string;
      japanShugiinRules?: {
        ruleVersion: string;
        districtSeats: number;
        listSeats: number;
        authorizedOnTurn?: number;
        reformBillId?: string;
      };
    }>;
    expect(inserted).toHaveLength(8);
    expect(inserted.reduce((sum, election) => sum + election.totalSeats, 0)).toBe(500);
    expect(inserted.every((election) => election.allocationMethod === undefined)).toBe(true);
    expect(inserted.find((election) => election.state === "KAN")).toMatchObject({
      totalSeats: 148,
      japanShugiinRules: {
        ruleVersion: "mixed-1994-v1",
        districtSeats: 85,
        listSeats: 63,
        authorizedOnTurn: 88,
        reformBillId: "bill-1994-reform",
      },
    });
  });

  it("cancels in-progress regular elections by id and withdraws their candidate rows", async () => {
    await triggerSnapElection(db as unknown as Db, "JP", new Date(), { reason: "pm-trigger" });

    // Elections collection was queried for active/upcoming shugiin races to cancel.
    const findCalls = db.collectionMocks["elections"]!.find.mock.calls;
    const cancelLookup = findCalls.find((c: unknown[]) =>
      (c[0] as { electionType?: { $in?: string[] } })?.electionType?.$in?.includes("shugiin")
    );
    expect(cancelLookup).toBeDefined();

    // Cancel updateMany targets the captured ids.
    const cancelCall = db.collectionMocks["elections"]!.updateMany.mock.calls[0];
    expect(cancelCall[0]).toHaveProperty("_id.$in");
    expect(cancelCall[1].$set.status).toBe("cancelled");

    // Candidate rows on the cancelled elections must be withdrawn so they
    // don't block re-slating in the new snap race (bug #0550).
    const candCall = db.collectionMocks["electionCandidates"]!.updateMany.mock.calls[0];
    expect(candCall[0]).toMatchObject({ status: "active" });
    expect(candCall[0]).toHaveProperty("electionId.$in");
    expect(candCall[1].$set.status).toBe("withdrawn");
    expect(candCall[1].$set.withdrawnAt).toBeInstanceOf(Date);
  });

  it("fails in-progress bills (via failInProgressBills helper)", async () => {
    const now = new Date();
    await triggerSnapElection(db as unknown as Db, "JP", now, { reason: "pm-trigger" });
    const { failInProgressBills } = await import("@/lib/turn/parliamentaryGovernment");
    expect(failInProgressBills).toHaveBeenCalledWith(expect.anything(), "JP", now);
  });

  it("throws SnapElectionError when limit reached and bypassLimits is false", async () => {
    setupMocks({
      currentTurn: 100,
      govDoc: {
        _id: "JP",
        countryId: "JP",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 2,
      },
      regions: [{ _id: "tokyo" }],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    await expect(
      triggerSnapElection(db as unknown as Db, "JP", new Date(), { reason: "pm-trigger" })
    ).rejects.toThrow(SnapElectionError);
    await expect(
      triggerSnapElection(db as unknown as Db, "JP", new Date(), { reason: "pm-trigger" })
    ).rejects.toThrow(/limit/i);
  });

  it("bypasses limit and cooldown when bypassLimits is true", async () => {
    setupMocks({
      currentTurn: 100,
      govDoc: {
        _id: "JP",
        countryId: "JP",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 2,
        lastSnapElectionTurn: 99,
      },
      regions: [{ _id: "tokyo" }],
      seats: [{ state: "tokyo", totalSeats: 25 }],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const result = await triggerSnapElection(db as unknown as Db, "JP", new Date(), {
      reason: "auto-snap",
      bypassLimits: true,
    });
    expect(result.electionsSpawned).toBe(1);
  });

  it("throws SnapElectionError when cooldown is active", async () => {
    setupMocks({
      currentTurn: 200,
      govDoc: {
        _id: "JP",
        countryId: "JP",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 1,
        lastSnapElectionTurn: 100, // 100 turns ago, cooldown is 336
      },
      regions: [{ _id: "tokyo" }],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    await expect(
      triggerSnapElection(db as unknown as Db, "JP", new Date(), { reason: "pm-trigger" })
    ).rejects.toThrow(/cooldown/i);
  });

  it("throws when country does not allow snap elections", async () => {
    setupMocks({
      currentTurn: 100,
      govDoc: {
        _id: "US",
        countryId: "US",
        status: "formed",
        pmCharacterId: new ObjectId(),
      },
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    await expect(
      triggerSnapElection(db as unknown as Db, "US", new Date(), { reason: "admin" })
    ).rejects.toThrow(/not allowed/i);
  });

  it("fails before mutation when no election regions are configured", async () => {
    setupMocks({
      currentTurn: 100,
      govDoc: {
        _id: "UK",
        countryId: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
      },
      regions: [],
    });

    await expect(
      triggerSnapElection(db as unknown as Db, "UK", new Date(), { reason: "pm-trigger" })
    ).rejects.toThrow(/no election regions/i);

    expect(db.collectionMocks["elections"]!.updateMany).not.toHaveBeenCalled();
    expect(db.collectionMocks["electionCandidates"]!.updateMany).not.toHaveBeenCalled();
    expect(db.collectionMocks["electedOfficials"]).toBeUndefined();
    expect(db.collectionMocks["governmentFormations"]!.updateOne).not.toHaveBeenCalled();
    const { failInProgressBills } = await import("@/lib/turn/parliamentaryGovernment");
    expect(failInProgressBills).not.toHaveBeenCalled();
  });

  it("uses snap_commons election type for UK", async () => {
    setupMocks({
      currentTurn: 100,
      govDoc: {
        _id: "UK",
        countryId: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
      },
      regions: [{ _id: "ENG" }],
      seats: [{ state: "ENG", totalSeats: 500 }],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const result = await triggerSnapElection(db as unknown as Db, "UK", new Date(), {
      reason: "pm-trigger",
    });
    expect(result.snapElectionType).toBe("snap_commons");
    const insertCall = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0];
    expect(insertCall[0].electionType).toBe("snap_commons");

    // Dissolution lapses live by-elections along with the regular races, so
    // none resolves on top of the delegation the snap elects.
    const cancelLookup = db.collectionMocks["elections"]!.find.mock.calls.find((c: unknown[]) =>
      (c[0] as { electionType?: { $in?: string[] } })?.electionType?.$in?.includes("commons")
    );
    expect((cancelLookup?.[0] as { electionType: { $in: string[] } }).electionType.$in).toEqual([
      "commons",
      "special_commons",
    ]);
  });

  it("vacates the dissolved Commons before government cleanup", async () => {
    vi.mocked(captureOfficeTransition).mockClear();
    const now = new Date("2026-09-28T12:00:00.000Z");
    setupMocks({
      currentTurn: 100,
      govDoc: {
        _id: "UK",
        countryId: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
      },
      regions: [{ _id: "ENG" }, { _id: "SCT" }],
      seats: [
        { state: "ENG", totalSeats: 500 },
        { state: "SCT", totalSeats: 59 },
      ],
    });

    db.collection("characters").find = vi
      .fn()
      .mockReturnValue({ toArray: async () => [{ _id: new ObjectId(), party: "1" }] });
    await triggerSnapElection(db as unknown as Db, "UK", now, {
      reason: "pm-trigger",
    });

    const officialDelete = db.collectionMocks["electedOfficials"]!.deleteMany;
    expect(officialDelete).toHaveBeenCalledWith({
      officeType: "commons",
      countryId: "UK",
    });
    expect(db.collectionMocks["characters"]!.updateMany).toHaveBeenCalledWith(
      { countryId: "UK", "currentOffice.type": "commons" },
      { $set: { currentOffice: null, updatedAt: now } }
    );
    expect(db.collectionMocks["npps"]!.updateMany).toHaveBeenCalledWith(
      { countryId: "UK", "currentOffice.type": "commons" },
      { $set: { currentOffice: null, updatedAt: now } }
    );
    expect(captureOfficeTransition).toHaveBeenCalledWith(
      expect.objectContaining({
        officeType: "commons",
        transitionType: "lost",
        selectionMethod: "removal",
        nationId: "UK",
        turn: 100,
        partyId: "1",
      })
    );

    const { unformGovernmentAndVacatePM } = await import("@/lib/turn/parliamentaryGovernment");
    expect(officialDelete.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(unformGovernmentAndVacatePM).mock.invocationCallOrder[0]!
    );
  });

  it("labels a snap election with its resolution year rather than its canonical cycle year", async () => {
    setupMocks({
      currentTurn: 1180,
      gameState: {
        startingYear: 1953,
        preset: "1953-default",
        preIterationTurns: 48,
        preIteration: { active: false },
      },
      govDoc: {
        _id: "UK",
        countryId: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
      },
      regions: [{ _id: "EAE" }],
      seats: [{ state: "EAE", totalSeats: 47 }],
      priorElections: [{ state: "EAE", electionType: "commons", cycle: 5 }],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    await triggerSnapElection(db as unknown as Db, "UK", new Date(), {
      reason: "pm-trigger",
    });

    const inserted = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0]?.[0];
    expect(inserted).toMatchObject({
      cycle: 6,
      startTurn: 1180,
      primaryEndTurn: 1204,
      endTurn: 1228,
      electionYear: 1977,
    });
  });

  it("elects as many seats as the last race where a country keeps no seat registry", async () => {
    setupMocks({
      currentTurn: 100,
      govDoc: {
        _id: "UK",
        countryId: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
      },
      regions: [{ _id: "ENG" }],
      seats: [],
      priorElections: [{ state: "ENG", electionType: "commons", cycle: 1, totalSeats: 73 }],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    await triggerSnapElection(db as unknown as Db, "UK", new Date(), { reason: "pm-trigger" });
    const insertCall = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0];
    expect(insertCall[0].totalSeats).toBe(73);
  });

  it("continues cycle numbering from prior election", async () => {
    setupMocks({
      currentTurn: 100,
      govDoc: {
        _id: "JP",
        countryId: "JP",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
      },
      regions: [{ _id: "tokyo" }],
      seats: [{ state: "tokyo", totalSeats: 25 }],
      priorElections: [{ state: "tokyo", electionType: "shugiin", cycle: 3 }],
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    await triggerSnapElection(db as unknown as Db, "JP", new Date(), { reason: "pm-trigger" });
    const insertCall = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0];
    expect(insertCall[0].cycle).toBe(4);
  });
});

describe("triggerSnapElection — VONC-active gate (Goal 2)", () => {
  function setupGateMocks(opts: {
    activeVonc: Record<string, unknown> | null;
    currentTurn?: number;
  }) {
    db = createMockDb();
    db.collectionMocks["gameState"] = {
      ...db.collection("gameState"),
      findOne: vi.fn().mockResolvedValue({ _id: "current", currentTurn: opts.currentTurn ?? 100 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue({
        _id: "UK",
        countryId: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
        lastSnapElectionTurn: null,
      }),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      findOne: vi.fn().mockResolvedValue(opts.activeVonc),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["elections"] = {
      ...db.collection("elections"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
        sort: vi.fn().mockReturnThis(),
        project: vi.fn().mockReturnThis(),
      }),
      insertMany: vi.fn().mockResolvedValue({ insertedIds: {} }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["electionCandidates"] = {
      ...db.collection("electionCandidates"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["bills"] = {
      ...db.collection("bills"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["states"] = {
      ...db.collection("states"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([{ _id: "ENG" }]),
        sort: vi.fn().mockReturnThis(),
        project: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["seats"] = {
      ...db.collection("seats"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
      }),
    } as MockDb["collectionMocks"][string];
  }

  it("throws SnapElectionError when PM-triggered snap runs with an active VONC", async () => {
    setupGateMocks({
      activeVonc: { _id: new ObjectId(), countryId: "UK", status: "active" },
    });

    await expect(
      triggerSnapElection(db as unknown as Db, "UK", new Date(), { reason: "pm-trigger" })
    ).rejects.toThrow(SnapElectionError);

    // Zero side effects on gate failure
    expect(db.collectionMocks["elections"].updateMany).not.toHaveBeenCalled();
    expect(db.collectionMocks["bills"].updateMany).not.toHaveBeenCalled();
    expect(db.collectionMocks["electedOfficials"]).toBeUndefined();
    expect(db.collectionMocks["governmentFormations"].updateOne).not.toHaveBeenCalled();
  });

  it("allows admin-triggered snap even with an active VONC (bypassLimits)", async () => {
    setupGateMocks({
      activeVonc: { _id: new ObjectId(), countryId: "UK", status: "active" },
    });

    await expect(
      triggerSnapElection(db as unknown as Db, "UK", new Date(), {
        reason: "admin",
        bypassLimits: true,
      })
    ).resolves.toBeDefined();
  });

  it.each([false, true])(
    "blocks a UK PM during post-election confidence, including limit bypass=%s, without writes",
    async (bypassLimits) => {
      setupGateMocks({ activeVonc: null });
      const confidenceVotes = db.collection("pmAppointmentVotes");
      vi.mocked(confidenceVotes.findOne).mockResolvedValue({
        _id: new ObjectId(),
        countryId: "UK",
        status: "active",
        isConfidenceMotion: true,
        // Elapsed time does not mean resolved: the turn must settle the vote.
        closesOnTurn: 99,
      });

      await expect(
        triggerSnapElection(db as unknown as Db, "UK", new Date(), {
          reason: "pm-trigger",
          bypassLimits,
        })
      ).rejects.toThrow("post-Commons election confidence vote is active");

      expect(confidenceVotes.findOne).toHaveBeenCalledWith({
        countryId: "UK",
        status: "active",
        isConfidenceMotion: true,
      });
      expect(db.collectionMocks.elections.updateMany).not.toHaveBeenCalled();
      expect(db.collectionMocks.elections.insertMany).not.toHaveBeenCalled();
      expect(db.collectionMocks.electionCandidates.updateMany).not.toHaveBeenCalled();
      expect(db.collectionMocks.bills.updateMany).not.toHaveBeenCalled();
      expect(db.collectionMocks.electedOfficials).toBeUndefined();
      expect(db.collectionMocks.characters).toBeUndefined();
      expect(db.collectionMocks.npps).toBeUndefined();
      expect(db.collectionMocks.governmentFormations.updateOne).not.toHaveBeenCalled();
    }
  );

  it.each([
    { countryId: "UK", status: "passed", isConfidenceMotion: true },
    { countryId: "UK", status: "failed", isConfidenceMotion: true },
    { countryId: "UK", status: "cancelled", isConfidenceMotion: true },
    { countryId: "UK", status: "active", isConfidenceMotion: false },
    { countryId: "JP", status: "active", isConfidenceMotion: true },
  ])("does not block a UK PM for an unrelated or settled vote: %j", async (vote) => {
    setupGateMocks({ activeVonc: null });
    const confidenceVotes = db.collection("pmAppointmentVotes");
    vi.mocked(confidenceVotes.findOne).mockImplementation(
      async (filter: Record<string, unknown>) =>
        Object.entries(filter ?? {}).every(
          ([key, value]) => vote[key as keyof typeof vote] === value
        )
          ? { _id: new ObjectId(), ...vote }
          : null
    );

    await expect(
      triggerSnapElection(db as unknown as Db, "UK", new Date(), { reason: "pm-trigger" })
    ).resolves.toBeDefined();
    expect(confidenceVotes.findOne).toHaveBeenCalledWith({
      countryId: "UK",
      status: "active",
      isConfidenceMotion: true,
    });
  });

  it.each(["admin", "auto-snap"] as const)(
    "preserves the %s path during a UK confidence motion",
    async (reason) => {
      setupGateMocks({ activeVonc: null });
      const confidenceVotes = db.collection("pmAppointmentVotes");
      vi.mocked(confidenceVotes.findOne).mockResolvedValue({
        _id: new ObjectId(),
        countryId: "UK",
        status: "active",
        isConfidenceMotion: true,
      });
      await expect(
        triggerSnapElection(db as unknown as Db, "UK", new Date(), { reason, bypassLimits: true })
      ).resolves.toBeDefined();
      expect(confidenceVotes.findOne).not.toHaveBeenCalled();
    }
  );

  it("leaves non-UK PM-triggered snap elections unchanged", async () => {
    setupGateMocks({ activeVonc: null });
    const confidenceVotes = db.collection("pmAppointmentVotes");
    vi.mocked(confidenceVotes.findOne).mockResolvedValue({
      _id: new ObjectId(),
      countryId: "JP",
      status: "active",
      isConfidenceMotion: true,
    });
    await expect(
      triggerSnapElection(db as unknown as Db, "JP", new Date(), { reason: "pm-trigger" })
    ).resolves.toBeDefined();
    expect(confidenceVotes.findOne).not.toHaveBeenCalled();
  });

  it("PM-triggered snap succeeds when VONC doc is in a non-active status", async () => {
    // Gate queries only status: "active" — this filter returns null.
    setupGateMocks({ activeVonc: null });

    await expect(
      triggerSnapElection(db as unknown as Db, "UK", new Date(), { reason: "pm-trigger" })
    ).resolves.toBeDefined();
  });
});

describe("regime-change snaps", () => {
  async function setupFor(
    countryId: string,
    regions: Array<{ _id: string }>,
    seats: Array<{ state: string; totalSeats: number }>,
    snapElectionsUsed = 0
  ) {
    setupMocks({
      currentTurn: 100,
      govDoc: {
        _id: countryId,
        countryId,
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed,
      },
      regions,
      seats,
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  }

  it("runs against a presidential country, which cannot normally snap", async () => {
    // supportsSnapElections is false for presidential, and US additionally sets
    // an explicit snapElectionsAllowed: false. A war-imposed settlement is not a
    // strategic dissolution, so that rule does not apply to it.
    await setupFor("US", [{ _id: "CA" }], [{ state: "CA", totalSeats: 52 }]);
    const result = await triggerSnapElection(db as unknown as Db, "US", new Date(), {
      reason: "regime-change",
      bypassLimits: true,
    });
    expect(result.snapElectionType).toBe("snap_house");
    expect(result.electionsSpawned).toBe(1);
    expect(db.collectionMocks["electedOfficials"]!.deleteMany).toHaveBeenCalledWith({
      officeType: "house",
      $or: [{ countryId: "US" }, { countryId: { $exists: false } }],
    });
  });

  it("runs against a one-party state", async () => {
    await setupFor("RU", [{ _id: "RSFSR" }], [{ state: "RSFSR", totalSeats: 300 }]);
    const result = await triggerSnapElection(db as unknown as Db, "RU", new Date(), {
      reason: "regime-change",
      bypassLimits: true,
    });
    expect(result.snapElectionType).toBe("snap_sovietOfTheUnion");
  });

  it("still refuses a PM-triggered snap in a presidential country", async () => {
    // The override is scoped to the REASON. The shipped rule is untouched for
    // every other caller.
    await setupFor("US", [{ _id: "CA" }], [{ state: "CA", totalSeats: 52 }]);
    await expect(
      triggerSnapElection(db as unknown as Db, "US", new Date(), { reason: "pm-trigger" })
    ).rejects.toThrow(/not allowed/i);
  });

  it("does not consume the head of government's snap allowance", async () => {
    // snapElectionsUsed is a budget the PM spends on strategic dissolutions. A
    // settlement imposed from outside must not spend it.
    await setupFor("UK", [{ _id: "ENG" }], [{ state: "ENG", totalSeats: 500 }], 1);
    const result = await triggerSnapElection(db as unknown as Db, "UK", new Date(), {
      reason: "regime-change",
      bypassLimits: true,
    });
    expect(result.snapElectionsUsed).toBe(1);
    const govUpdate = db.collectionMocks["governmentFormations"]!.updateOne.mock.calls[0]?.[1];
    expect(JSON.stringify(govUpdate)).not.toContain("snapElectionsUsed");
  });

  it("stamps imposedSnap on the elections it spawns", async () => {
    // Read by the perpetual spawner, which must not shift the LARP calendar
    // after a snap the target did not call.
    await setupFor("US", [{ _id: "CA" }], [{ state: "CA", totalSeats: 52 }]);
    await triggerSnapElection(db as unknown as Db, "US", new Date(), {
      reason: "regime-change",
      bypassLimits: true,
    });
    const inserted = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0];
    expect(inserted[0].imposedSnap).toBe(true);
  });

  it("stamps a conversion's terms on every race it spawns, and only then", async () => {
    await setupFor(
      "US",
      [{ _id: "CA" }, { _id: "TX" }],
      [
        { state: "CA", totalSeats: 52 },
        { state: "TX", totalSeats: 38 },
      ]
    );
    const conversionTerms = { formerRulingPartyId: "1", legacyReservationPct: 20 };
    await triggerSnapElection(db as unknown as Db, "US", new Date(), {
      reason: "regime-change",
      bypassLimits: true,
      conversionTerms,
    });
    const inserted = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0] as {
      conversionTerms?: unknown;
    }[];
    expect(inserted).toHaveLength(2);
    for (const doc of inserted) expect(doc.conversionTerms).toEqual(conversionTerms);

    await setupFor("UK", [{ _id: "ENG" }], [{ state: "ENG", totalSeats: 500 }]);
    await triggerSnapElection(db as unknown as Db, "UK", new Date(), { reason: "pm-trigger" });
    const plain = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0] as {
      conversionTerms?: unknown;
    }[];
    expect(plain[0].conversionTerms).toBeUndefined();
  });

  it("does not stamp imposedSnap on a PM-triggered snap", async () => {
    await setupFor("UK", [{ _id: "ENG" }], [{ state: "ENG", totalSeats: 500 }]);
    await triggerSnapElection(db as unknown as Db, "UK", new Date(), { reason: "pm-trigger" });
    const inserted = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0];
    expect(inserted[0].imposedSnap).toBeUndefined();
    expect(inserted[0].snapLegitimacy).toBeDefined();
    expect(typeof inserted[0].snapLegitimacy.score).toBe("number");
  });

  it("blocks an outgoing PM during the post-election formation window after losing majority", async () => {
    setupMocks({
      currentTurn: 120,
      govDoc: {
        _id: "JP",
        countryId: "JP",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
        lastSnapElectionTurn: null,
        formedTurn: 50,
        governingPartyId: "1",
        seatsByParty: { "1": 180, "2": 220 },
        lostMajority: true,
        totalSeatsSupporting: 180,
        totalSeats: 465,
        majorityThreshold: 233,
      } as Parameters<typeof setupMocks>[0]["govDoc"],
      regions: [{ _id: "JP_TOKYO" }],
      seats: [{ state: "JP_TOKYO", totalSeats: 30 }],
      priorElections: [
        { state: "JP_TOKYO", electionType: "shugiin", cycle: 2, endTurn: 110 } as {
          state: string;
          electionType: string;
          cycle: number;
        },
      ],
    });

    await expect(
      triggerSnapElection(db as unknown as Db, "JP", new Date(), { reason: "pm-trigger" })
    ).rejects.toThrow("Post-election formation guardrail active");
    expect(db.collectionMocks.elections.insertMany).not.toHaveBeenCalled();
  });

  it("records opportunistic backlash modifier on an early PM snap with comfortable majority", async () => {
    setupMocks({
      currentTurn: 130,
      govDoc: {
        _id: "UK",
        countryId: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
        lastSnapElectionTurn: null,
        formedTurn: 112,
        governingPartyId: "1",
        coalitionPartyIds: ["1", "3"],
        seatsByParty: { "1": 360, "2": 200, "3": 40 },
        lostMajority: false,
        totalSeatsSupporting: 400,
        totalSeats: 650,
        majorityThreshold: 326,
      } as Parameters<typeof setupMocks>[0]["govDoc"],
      regions: [{ _id: "ENG" }],
      seats: [{ state: "ENG", totalSeats: 500 }],
      priorElections: [
        { state: "ENG", electionType: "commons", cycle: 2, endTurn: 110 } as {
          state: string;
          electionType: string;
          cycle: number;
        },
      ],
    });
    db.collectionMocks["governmentApprovals"] = {
      ...db.collection("governmentApprovals"),
      findOne: vi.fn().mockResolvedValue({ _id: "UK", approvalRating: 64 }),
    } as MockDb["collectionMocks"][string];

    const result = await triggerSnapElection(db as unknown as Db, "UK", new Date(), {
      reason: "pm-trigger",
      actorName: "PM Thatcher",
    });

    expect(result.snapLegitimacy?.verdict).toBe("brazen_opportunism");
    expect(result.snapLegitimacy?.callingPartyIds).toEqual(["1", "3"]);
    expect(result.snapLegitimacy?.callingPartyModifier).toBeLessThan(0.93);
    const inserted = db.collectionMocks["elections"]!.insertMany.mock.calls[0]?.[0];
    expect(inserted[0].snapLegitimacy).toEqual(result.snapLegitimacy);
  });

  it("threads gov.coalitionPact into snap legitimacy scoring on trigger", async () => {
    setupMocks({
      currentTurn: 180,
      govDoc: {
        _id: "UK",
        countryId: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        snapElectionsUsed: 0,
        lastSnapElectionTurn: null,
        formedTurn: 80,
        governingPartyId: "1",
        coalitionPartyIds: ["1", "2"],
        seatsByParty: { "1": 290, "2": 60, "3": 300 },
        lostMajority: false,
        totalSeatsSupporting: 350,
        totalSeats: 650,
        majorityThreshold: 326,
        coalitionPact: {
          id: "pact-1",
          partnerPartyIds: ["2"],
          kind: "coalition",
          promisedCabinetSeatsByParty: { "2": 2 },
          redLineDomains: ["healthcare"],
          signedAtTurn: 80,
          status: "broken",
          brokenBy: "partner",
          breaches: [],
        },
      } as Parameters<typeof setupMocks>[0]["govDoc"],
      regions: [{ _id: "ENG" }],
      seats: [{ state: "ENG", totalSeats: 500 }],
      priorElections: [
        { state: "ENG", electionType: "commons", cycle: 2, endTurn: 10 } as {
          state: string;
          electionType: string;
          cycle: number;
        },
      ],
    });
    db.collectionMocks["governmentApprovals"] = {
      ...db.collection("governmentApprovals"),
      findOne: vi.fn().mockResolvedValue({ _id: "UK", approvalRating: 50 }),
    } as MockDb["collectionMocks"][string];

    const result = await triggerSnapElection(db as unknown as Db, "UK", new Date(), {
      reason: "pm-trigger",
      actorName: "PM Starmer",
    });

    expect(result.snapLegitimacy?.factors.some((f) => f.code === "pact_broken_by_partner")).toBe(
      true
    );
    expect(result.snapLegitimacy?.callingPartyModifier).toBeCloseTo(1.03, 4);
  });
});
