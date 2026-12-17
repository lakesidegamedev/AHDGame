vi.mock("@/lib/turn/withTurnValueSettlement", () => ({
  withTurnValueSettlement: async (
    db: unknown,
    _phase: string,
    _turn: number,
    work: (db: unknown) => unknown
  ) => work(db),
}));
vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

/**
 * Unit tests for ukGovernmentFormation — seat updates + post-election reset.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Db } from "mongodb";
import { tallyCommonsSeatsByParty } from "../countries/uk/governmentFormation";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
const snapSpy = vi.fn().mockResolvedValue({ electionsSpawned: 1 });
vi.mock("@/lib/elections/resolution/snapElection", () => ({
  triggerSnapElection: (...a: unknown[]) => snapSpy(...a),
}));

let db: MockDb;
beforeEach(async () => {
  vi.resetAllMocks();
  db = createMockDb();
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

  // Pre-register all collections used by these tests so collectionMocks is populated
  // before individual tests set mock return values on them.
  for (const name of [
    "electedOfficials",
    "governmentFormations",
    "coalitions",
    "pmAppointmentVotes",
    "noConfidenceVotes",
    "cabinetMembers",
    "ukCabinetCooldowns",
    "governmentApprovals",
    "ukGovernment",
    "ukNhsState",
    "gameConfig",
  ]) {
    db.collection(name);
  }
  db.collectionMocks.gameConfig.findOne.mockResolvedValue({ governmentConfidenceEnabled: true });
});

const NOW = new Date("2025-06-15T12:00:00Z");

// ---------------------------------------------------------------------------
// tallyCommonsSeatsByParty
// ---------------------------------------------------------------------------

describe("tallyCommonsSeatsByParty", () => {
  it("sums seats by party from electedOfficials", async () => {
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { party: "1", seatsHeld: 340, officeType: "commons", countryId: "UK" },
        { party: "1", seatsHeld: 10, officeType: "commons", countryId: "UK" },
        { party: "2", seatsHeld: 200, officeType: "commons", countryId: "UK" },
        { party: "3", seatsHeld: 100, officeType: "commons", countryId: "UK" },
        // No party — should be skipped
        { party: null, seatsHeld: 5, officeType: "commons", countryId: "UK" },
      ]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    const result = await tallyCommonsSeatsByParty(db as unknown as Db);

    expect(result).toEqual({ "1": 350, "2": 200, "3": 100 });
    // The shared tally projects to the two fields it reads; the seat count is
    // what this test is about.
    expect(db.collectionMocks["electedOfficials"]!.find).toHaveBeenCalledWith(
      { officeType: "commons", countryId: "UK" },
      { projection: { party: 1, seatsHeld: 1 } }
    );
  });
});

// ---------------------------------------------------------------------------
// getLargestParty
// ---------------------------------------------------------------------------

describe("getLargestParty", () => {
  it("returns party with most seats", async () => {
    const { getLargestParty } = await import("../countries/uk/governmentFormation");
    expect(getLargestParty({ "1": 340, "2": 200, "3": 100 })).toBe("1");
  });

  it("returns null for empty map", async () => {
    const { getLargestParty } = await import("../countries/uk/governmentFormation");
    expect(getLargestParty({})).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// updateGovernmentSeats
// ---------------------------------------------------------------------------

describe("updateGovernmentSeats", () => {
  it("updates seatsByParty and detects lost majority for majority government", async () => {
    const { updateGovernmentSeats } = await import("../countries/uk/governmentFormation");

    // Existing government: majority formed with 340 seats
    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue({
      _id: "UK",
      countryId: "UK",
      status: "formed",
      formationType: "majority",
      governingPartyId: "1",
      coalitionId: null,
      lostMajority: false,
      totalSeatsSupporting: 340,
      majorityThreshold: 326,
    });

    // New tally: party 1 dropped below majority
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { party: "1", seatsHeld: 300, officeType: "commons", countryId: "UK" },
        { party: "2", seatsHeld: 250, officeType: "commons", countryId: "UK" },
        { party: "3", seatsHeld: 100, officeType: "commons", countryId: "UK" },
      ]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    await updateGovernmentSeats();

    const updateCall = db.collectionMocks["governmentFormations"]!.updateOne.mock.calls[0];
    expect(updateCall).toBeDefined();
    const updateDoc = updateCall![1] as { $set: Record<string, unknown> };
    expect(updateDoc.$set.seatsByParty).toEqual({ "1": 300, "2": 250, "3": 100 });
    expect(updateDoc.$set.totalSeatsSupporting).toBe(300);
    expect(updateDoc.$set.lostMajority).toBe(true);
  });

  it("calculates coalition seats dynamically from coalitions collection", async () => {
    const { updateGovernmentSeats } = await import("../countries/uk/governmentFormation");

    // Coalition government: parties 1 and 2 together have 330 seats
    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue({
      _id: "UK",
      countryId: "UK",
      status: "formed",
      formationType: "coalition",
      governingPartyId: "1",
      coalitionId: 5,
      lostMajority: false,
      totalSeatsSupporting: 330,
      majorityThreshold: 326,
    });

    // Coalition doc with two member parties
    db.collectionMocks["coalitions"]!.findOne.mockResolvedValue({
      sequentialId: 5,
      countryId: "UK",
      members: [{ partySequentialId: 1 }, { partySequentialId: 2 }],
    });

    // Current tally
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { party: "1", seatsHeld: 200, officeType: "commons", countryId: "UK" },
        { party: "2", seatsHeld: 150, officeType: "commons", countryId: "UK" },
        { party: "3", seatsHeld: 100, officeType: "commons", countryId: "UK" },
      ]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    await updateGovernmentSeats();

    const updateCall = db.collectionMocks["governmentFormations"]!.updateOne.mock.calls[0];
    const updateDoc = updateCall![1] as { $set: Record<string, unknown> };
    // Coalition total = 200 + 150 = 350
    expect(updateDoc.$set.totalSeatsSupporting).toBe(350);
    expect(updateDoc.$set.lostMajority).toBe(false);
  });

  it("does not set lostMajority for minority governments", async () => {
    const { updateGovernmentSeats } = await import("../countries/uk/governmentFormation");

    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue({
      _id: "UK",
      countryId: "UK",
      status: "formed",
      formationType: "minority",
      governingPartyId: "1",
      coalitionId: null,
      lostMajority: false,
      totalSeatsSupporting: 280,
      majorityThreshold: 326,
    });

    // Minority party loses some seats but still below majority — no lostMajority
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { party: "1", seatsHeld: 260, officeType: "commons", countryId: "UK" },
        { party: "2", seatsHeld: 200, officeType: "commons", countryId: "UK" },
      ]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    await updateGovernmentSeats();

    const updateCall = db.collectionMocks["governmentFormations"]!.updateOne.mock.calls[0];
    const updateDoc = updateCall![1] as { $set: Record<string, unknown> };
    expect(updateDoc.$set.lostMajority).toBe(false);
  });

  it("seeds the document when no government doc exists and no legacy PM found", async () => {
    const { updateGovernmentSeats } = await import("../countries/uk/governmentFormation");

    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue(null);
    // Pre-initialize and mock legacy collections
    db.collection("ukGovernment");
    db.collection("parliamentaryGovernments");
    db.collectionMocks["ukGovernment"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["parliamentaryGovernments"]!.findOne.mockResolvedValue(null);

    await updateGovernmentSeats();

    // Should upsert a new document in "pending" status
    expect(db.collectionMocks["governmentFormations"]!.updateOne).toHaveBeenCalledWith(
      { _id: "UK" },
      expect.objectContaining({
        $set: expect.objectContaining({ status: "pending" }),
      }),
      { upsert: true }
    );
  });
});

// ---------------------------------------------------------------------------
// resetGovernmentAfterElection
// ---------------------------------------------------------------------------

describe("updateGovernmentSeats per-turn gauges (ticket #858)", () => {
  function existingGovernment() {
    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue({
      _id: "UK",
      countryId: "UK",
      status: "formed",
      pmCharacterId: "test-seated-prime-minister",
      formationType: "majority",
      governingPartyId: "1",
      coalitionId: null,
      lostMajority: false,
      totalSeatsSupporting: 340,
      majorityThreshold: 326,
    });
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { party: "1", seatsHeld: 340, officeType: "commons", countryId: "UK" },
        ]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });
    db.collectionMocks["governmentApprovals"]!.findOne.mockResolvedValue({
      _id: "UK",
      approvalRating: 55,
    });
  }

  it("ticks the confidence gauge and NHS quality on a turn where the government doc already exists", async () => {
    // Regression: both ticks lived inside the one-time seed function, which the
    // existing-doc branch returned before reaching, so on a live world neither
    // collection was ever written.
    const { updateGovernmentSeats } = await import("../countries/uk/governmentFormation");
    existingGovernment();
    await updateGovernmentSeats();

    const gaugeWrite = db.collectionMocks["governmentFormations"]!.updateOne.mock.calls.at(-1);
    expect(gaugeWrite).toBeDefined();
    expect((gaugeWrite![1] as { $set: Record<string, unknown> }).$set.confidenceGauge).toBeTypeOf(
      "number"
    );
    expect(gaugeWrite![2]).toEqual({ upsert: false });

    const nhsWrite = db.collectionMocks["ukNhsState"]!.updateOne.mock.calls[0];
    expect(nhsWrite).toBeDefined();
    expect((nhsWrite![1] as { $set: Record<string, unknown> }).$set.quality).toBeTypeOf("number");
    expect(snapSpy).not.toHaveBeenCalled();
  });

  it.each([null, { governmentConfidenceEnabled: false }])(
    "keeps NHS processing but freezes confidence and dissolution for %j",
    async (config) => {
      const { updateGovernmentSeats } = await import("../countries/uk/governmentFormation");
      existingGovernment();
      db.collectionMocks.gameConfig.findOne.mockResolvedValue(config);
      db.collectionMocks.ukGovernment.findOne.mockResolvedValue({
        _id: "current",
        confidenceGauge: 0,
      });
      const previous = process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION;
      process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION = "1";
      try {
        await updateGovernmentSeats();
      } finally {
        if (previous === undefined) delete process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION;
        else process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION = previous;
      }
      expect(snapSpy).not.toHaveBeenCalled();
      const gaugeWrites = db.collectionMocks.governmentFormations.updateOne.mock.calls.filter(
        ([, update]) => Object.hasOwn(update.$set ?? {}, "confidenceGauge")
      );
      expect(gaugeWrites).toEqual([]);
      expect(db.collectionMocks.ukNhsState.updateOne).toHaveBeenCalled();
    }
  );

  it("dissolves Parliament through the snap path when the gauge bottoms out and the flag is on", async () => {
    const { updateGovernmentSeats } = await import("../countries/uk/governmentFormation");
    existingGovernment();
    db.collectionMocks["governmentApprovals"]!.findOne.mockResolvedValue({
      _id: "UK",
      approvalRating: 0,
    });
    // Gauge already at the floor; one more erosion tick keeps it there.
    db.collectionMocks["ukGovernment"]!.findOne.mockResolvedValue({
      _id: "current",
      confidenceGauge: 0,
    });
    const prev = process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION;
    process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION = "1";
    try {
      await updateGovernmentSeats();
    } finally {
      if (prev === undefined) delete process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION;
      else process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION = prev;
    }
    expect(snapSpy).toHaveBeenCalledTimes(1);
    expect(snapSpy.mock.calls[0][1]).toBe("UK");
    expect((snapSpy.mock.calls[0][3] as { reason: string; bypassLimits: boolean }).reason).toBe(
      "auto-snap"
    );
  });

  it("does not dissolve when the flag is off, even at the floor", async () => {
    const { updateGovernmentSeats } = await import("../countries/uk/governmentFormation");
    existingGovernment();
    db.collectionMocks["governmentApprovals"]!.findOne.mockResolvedValue({
      _id: "UK",
      approvalRating: 0,
    });
    db.collectionMocks["ukGovernment"]!.findOne.mockResolvedValue({
      _id: "current",
      confidenceGauge: 0,
    });
    delete process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION;
    await updateGovernmentSeats();
    expect(snapSpy).not.toHaveBeenCalled();
  });
});

describe("resetGovernmentAfterElection", () => {
  it("resets government to pending with fresh seat data and increments cycle", async () => {
    const { resetGovernmentAfterElection } = await import("../countries/uk/governmentFormation");

    // Existing doc — cycle 3
    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue({
      _id: "UK",
      cycle: 3,
      createdAt: new Date("2025-01-01"),
    });

    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { party: "1", seatsHeld: 340, officeType: "commons", countryId: "UK" },
        { party: "2", seatsHeld: 200, officeType: "commons", countryId: "UK" },
      ]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    await resetGovernmentAfterElection(NOW);

    // Find the cycle-fields upsert call (refactor: unformGovernmentAndVacatePM
    // may have written an earlier non-upsert update on the same collection).
    const calls = db.collectionMocks["governmentFormations"]!.updateOne.mock.calls;
    const upsertCall = calls.find((c) => (c[1] as { $set?: { cycle?: number } }).$set?.cycle === 4);
    expect(upsertCall).toBeDefined();
    const filter = upsertCall![0];
    const update = upsertCall![1] as { $set: Record<string, unknown> };
    const options = upsertCall![2];

    expect(filter).toEqual({ _id: "UK" });
    expect(options).toEqual({ upsert: true });
    expect(update.$set.cycle).toBe(4); // incremented
    expect(update.$set.status).toBe("pending");
    expect(update.$set.formationType).toBeNull();
    expect(update.$set.governingPartyId).toBe("1"); // largest party
    expect(update.$set.pmCharacterId).toBeNull();
    expect(update.$set.pmName).toBeNull();
    expect(update.$set.seatsByParty).toEqual({ "1": 340, "2": 200 });
    expect(update.$set.lostMajority).toBe(false);
    expect(update.$set.activeVoteId).toBeNull();
  });

  it("starts cycle at 1 when no existing doc", async () => {
    const { resetGovernmentAfterElection } = await import("../countries/uk/governmentFormation");

    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue(null);

    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { party: "2", seatsHeld: 150, officeType: "commons", countryId: "UK" },
        ]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    await resetGovernmentAfterElection(NOW);

    const upsertCall = db.collectionMocks["governmentFormations"]!.updateOne.mock.calls[0];
    const update = upsertCall![1] as { $set: Record<string, unknown> };
    expect(update.$set.cycle).toBe(1);
  });

  it("cancels active pmAppointmentVotes and noConfidenceVotes", async () => {
    const { resetGovernmentAfterElection } = await import("../countries/uk/governmentFormation");

    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue({
      _id: "UK",
      cycle: 1,
      createdAt: new Date("2025-01-01"),
    });

    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    await resetGovernmentAfterElection(NOW);

    // Active pmAppointmentVotes cancelled
    const pmVoteUpdate = db.collectionMocks["pmAppointmentVotes"]!.updateMany;
    expect(pmVoteUpdate).toHaveBeenCalledWith(
      { countryId: "UK", status: "active" },
      expect.objectContaining({ $set: expect.objectContaining({ status: "cancelled" }) })
    );

    // Active noConfidenceVotes cancelled
    const noConfUpdate = db.collectionMocks["noConfidenceVotes"]!.updateMany;
    expect(noConfUpdate).toHaveBeenCalledWith(
      { countryId: "UK", status: "active" },
      expect.objectContaining({ $set: expect.objectContaining({ status: "cancelled" }) })
    );
  });

  it("clears cabinetMembers and ukCabinetCooldowns", async () => {
    const { resetGovernmentAfterElection } = await import("../countries/uk/governmentFormation");

    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue({
      _id: "UK",
      cycle: 2,
      createdAt: new Date("2025-01-01"),
    });

    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    await resetGovernmentAfterElection(NOW);

    expect(db.collectionMocks["cabinetMembers"]!.deleteMany).toHaveBeenCalledWith({
      countryId: "UK",
    });
    expect(db.collectionMocks["ukCabinetCooldowns"]!.deleteMany).toHaveBeenCalledWith({
      countryId: "UK",
    });
  });
});
