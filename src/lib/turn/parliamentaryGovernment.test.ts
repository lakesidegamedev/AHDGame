vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { seedCountryStateFromConfig } from "@/lib/countryState/seed";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/discordWebhooks", () => ({
  sendCountryGameEvent: vi.fn().mockResolvedValue(undefined),
  DISCORD_COLORS: { govCollapsed: 0, govFormed: 0 },
}));
vi.mock("@/lib/notifications", () => ({
  createNotifications: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/congress/governmentVoteBreakdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/congress/governmentVoteBreakdown")>();
  return {
    ...actual,
    computeParliamentaryGovernmentTally: vi.fn(actual.computeParliamentaryGovernmentTally),
  };
});

const officeCapture = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const billCapture = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/analytics/officeTransitionAnalytics", () => ({
  captureOfficeTransition: officeCapture,
}));
vi.mock("@/lib/analytics/billStatusAnalytics", () => ({ captureBillStatusChanged: billCapture }));

let db: MockDb;

beforeEach(async () => {
  officeCapture.mockClear();
  billCapture.mockClear();
  db = createMockDb();
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
});

import { ObjectId } from "mongodb";
import {
  cancelActiveNoConfidenceVotes,
  failInProgressBills,
  unformGovernmentAndVacatePM,
  resolveParliamentaryNoConfidenceVote,
  resetParliamentaryGovernmentAfterElection,
  updateParliamentaryGovernmentSeats,
  updateSeatCountsOnly,
  openConfidenceMotionForIncumbent,
  resolveParliamentaryAppointmentVote,
  checkAppointmentEligibility,
  isVoteClosed,
  noConfidenceMotionCarries,
  autoVoteNPPsForNoConfidence,
} from "./parliamentaryGovernment";

describe("isVoteClosed — turn-based with closesAt fallback", () => {
  const now = new Date("2026-05-29T22:00:00Z");
  it("uses closesOnTurn when present: closed iff currentTurn >= closesOnTurn", () => {
    expect(isVoteClosed({ closesOnTurn: 110, closesAt: new Date("2000-01-01") }, 109, now)).toBe(
      false
    );
    expect(isVoteClosed({ closesOnTurn: 110, closesAt: new Date("2100-01-01") }, 110, now)).toBe(
      true
    );
  });
  it("freezes during pause: same currentTurn → same result regardless of real time", () => {
    const vote = { closesOnTurn: 110, closesAt: new Date("2000-01-01") };
    expect(isVoteClosed(vote, 105, new Date("2030-01-01"))).toBe(false);
  });
  it("falls back to closesAt when closesOnTurn is absent (pre-backfill docs)", () => {
    expect(isVoteClosed({ closesAt: new Date("2026-05-29T23:00:00Z") }, 105, now)).toBe(false);
    expect(isVoteClosed({ closesAt: new Date("2026-05-29T21:00:00Z") }, 105, now)).toBe(true);
  });
});

describe("cancelActiveNoConfidenceVotes", () => {
  it("cancels every active VONC for the given country and returns the count", async () => {
    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 2 }),
    } as MockDb["collectionMocks"][string];

    const now = new Date("2026-04-21T12:00:00Z");
    const count = await cancelActiveNoConfidenceVotes(db as unknown as Db, "UK", now);

    expect(count).toBe(2);
    expect(db.collectionMocks["noConfidenceVotes"].updateMany).toHaveBeenCalledWith(
      { countryId: "UK", status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    );
  });

  it("returns 0 and does not throw for countries with no active VONCs", async () => {
    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    const count = await cancelActiveNoConfidenceVotes(db as unknown as Db, "US", new Date());
    expect(count).toBe(0);
  });
});

describe("failInProgressBills", () => {
  it("reports only dissolution failures confirmed by the bulk write timestamp", async () => {
    const billId = new ObjectId();
    db.collection("bills");
    db.collection("gameState");
    db.collectionMocks.bills.find
      .mockReturnValueOnce({
        toArray: async () => [
          { _id: billId, status: "active", category: "economic", provisions: [{ type: "policy" }] },
        ],
      })
      .mockReturnValueOnce({ toArray: async () => [{ _id: billId }] });
    db.collectionMocks.bills.updateMany.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.gameState.findOne.mockResolvedValue({ currentTurn: 42 });
    expect(await failInProgressBills(db as unknown as Db, "UK", new Date())).toBe(1);
    expect(billCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        billId: billId.toString(),
        fromStatus: "active",
        toStatus: "failed",
        scope: "national",
        turn: 42,
      })
    );
  });

  it("fails lower-chamber in-progress bills only and returns count", async () => {
    db.collectionMocks["bills"] = {
      ...db.collection("bills"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 3 }),
    } as MockDb["collectionMocks"][string];

    const now = new Date("2026-04-21T12:00:00Z");
    const count = await failInProgressBills(db as unknown as Db, "UK", now);

    expect(count).toBe(3);
    expect(db.collectionMocks["bills"].updateMany).toHaveBeenCalledWith(
      {
        countryId: "UK",
        currentChamber: "commons",
        status: {
          $in: [
            "proposed",
            "active",
            "passed_origin",
            "active_other",
            // A dissolution kills bills mid-vote in BOTH chambers too.
            "active_both",
            "override_shugiin",
            "veto_override",
            "vetoed",
          ],
        },
      },
      { $set: { status: "failed", failedAt: now, updatedAt: now } }
    );
  });

  it("uses the correct lower-chamber key for each country", async () => {
    db.collectionMocks["bills"] = {
      ...db.collection("bills"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    await failInProgressBills(db as unknown as Db, "US", new Date());
    expect(db.collectionMocks["bills"].updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ countryId: "US", currentChamber: "house" }),
      expect.anything()
    );

    await failInProgressBills(db as unknown as Db, "JP", new Date());
    expect(db.collectionMocks["bills"].updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ countryId: "JP", currentChamber: "shugiin" }),
      expect.anything()
    );
  });

  it("does not include enrolled or cabinet_review in the fail-status list", async () => {
    db.collectionMocks["bills"] = {
      ...db.collection("bills"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    await failInProgressBills(db as unknown as Db, "JP", new Date());
    const filter = (db.collectionMocks["bills"].updateMany as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as { status: { $in: string[] } };
    expect(filter.status.$in).not.toContain("enrolled");
    expect(filter.status.$in).not.toContain("cabinet_review");
  });
});

describe("unformGovernmentAndVacatePM", () => {
  function setupGovMocks(opts: { existing: Record<string, unknown> | null; currentTurn: number }) {
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue(opts.existing),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["gameState"] = {
      ...db.collection("gameState"),
      findOne: vi.fn().mockResolvedValue({ _id: "current", currentTurn: opts.currentTurn }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["cabinetMembers"] = {
      ...db.collection("cabinetMembers"),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["ukCabinetCooldowns"] = {
      ...db.collection("ukCabinetCooldowns"),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["characters"] = {
      ...db.collection("characters"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["npps"] = {
      ...db.collection("npps"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
  }

  it("unforms a formed gov: sets pending state, clears PM fields, re-arms vacancy clock, clears cabinet and PM office (collapsedAt: now for snap)", async () => {
    setupGovMocks({
      existing: {
        _id: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        pmVacancyDeadlineTurn: null,
      },
      currentTurn: 100,
    });
    const now = new Date("2026-04-21T12:00:00Z");

    await unformGovernmentAndVacatePM(db as unknown as Db, "UK", now, { reason: "snap" });

    const updateOneCall = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls[0];
    expect(updateOneCall[0]).toEqual({ _id: "UK" });
    expect(updateOneCall[1].$set).toMatchObject({
      status: "pending",
      pmCharacterId: null,
      pmName: null,
      formationType: null,
      lostMajority: false,
      coalitionId: null,
      coalitionPartyIds: null,
      activeVoteId: null,
      collapsedAt: now,
      formedAt: null,
      formedTurn: null,
      updatedAt: now,
      pmVacancyDeadlineTurn: 100 + 96,
    });

    expect(db.collectionMocks["cabinetMembers"].deleteMany).toHaveBeenCalledWith({
      countryId: "UK",
    });
    expect(db.collectionMocks["ukCabinetCooldowns"].deleteMany).toHaveBeenCalledWith({
      countryId: "UK",
    });
    expect(db.collectionMocks["characters"].updateMany).toHaveBeenCalledWith(
      { "currentOffice.type": "primeMinister", countryId: "UK" },
      { $set: { currentOffice: null, updatedAt: now } }
    );
    expect(db.collectionMocks["npps"].updateMany).toHaveBeenCalledWith(
      { "currentOffice.type": "primeMinister", countryId: "UK" },
      { $set: { currentOffice: null, updatedAt: now } }
    );
  });

  it("cancels an active no-confidence motion when the PM leaves office", async () => {
    setupGovMocks({
      existing: { _id: "UK", status: "formed", pmCharacterId: new ObjectId() },
      currentTurn: 100,
    });
    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    const now = new Date("2026-04-21T12:00:00Z");

    await unformGovernmentAndVacatePM(db as unknown as Db, "UK", now, {
      reason: "confidence-motion-failed",
    });

    expect(db.collectionMocks["noConfidenceVotes"].updateMany).toHaveBeenCalledWith(
      { countryId: "UK", status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    );
  });

  it("emits the actual player PM departure on loss of confidence", async () => {
    setupGovMocks({ existing: { _id: "UK", status: "formed", formedTurn: 20 }, currentTurn: 50 });
    db.collectionMocks.characters.find.mockReturnValue({
      toArray: async () => [
        { _id: new ObjectId(), party: "1", careerHistory: [{ type: "appointed" }] },
      ],
    });
    await unformGovernmentAndVacatePM(db as unknown as Db, "UK", new Date(), {
      reason: "no-confidence",
    });
    expect(officeCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        officeType: "primeMinister",
        transitionType: "lost",
        selectionMethod: "removal",
        tenureTurns: 30,
        partyId: "1",
        turn: 50,
      })
    );
  });

  it("sets collapsedAt: null for reason='post-election'", async () => {
    setupGovMocks({
      existing: { _id: "UK", status: "pending", pmCharacterId: null, pmVacancyDeadlineTurn: null },
      currentTurn: 200,
    });
    const now = new Date("2026-04-21T12:00:00Z");

    await unformGovernmentAndVacatePM(db as unknown as Db, "UK", now, { reason: "post-election" });

    const update = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls[0][1].$set;
    expect(update.collapsedAt).toBeNull();
  });

  it("sets collapsedAt: now for reason='no-confidence'", async () => {
    setupGovMocks({
      existing: { _id: "UK", status: "formed", pmCharacterId: new ObjectId() },
      currentTurn: 50,
    });
    const now = new Date("2026-04-21T12:00:00Z");

    await unformGovernmentAndVacatePM(db as unknown as Db, "UK", now, { reason: "no-confidence" });

    const update = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls[0][1].$set;
    expect(update.collapsedAt).toEqual(now);
  });

  it("re-arms vacancy clock even when one was already set (matches existing behavior)", async () => {
    setupGovMocks({
      existing: { _id: "UK", status: "pending", pmCharacterId: null, pmVacancyDeadlineTurn: 42 },
      currentTurn: 100,
    });
    const now = new Date();

    await unformGovernmentAndVacatePM(db as unknown as Db, "UK", now, { reason: "snap" });

    const update = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls[0][1].$set;
    expect(update.pmVacancyDeadlineTurn).toBe(100 + 96);
  });

  it("is a no-op when governmentFormations record does not exist", async () => {
    setupGovMocks({ existing: null, currentTurn: 0 });
    const now = new Date();

    await unformGovernmentAndVacatePM(db as unknown as Db, "US", now, { reason: "snap" });

    expect(db.collectionMocks["governmentFormations"].updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks["cabinetMembers"].deleteMany).not.toHaveBeenCalled();
    expect(db.collectionMocks["characters"].updateMany).not.toHaveBeenCalled();
  });

  it("scopes PM office clear to the given country", async () => {
    setupGovMocks({
      existing: { _id: "UK", status: "formed", pmCharacterId: new ObjectId() },
      currentTurn: 0,
    });
    await unformGovernmentAndVacatePM(db as unknown as Db, "UK", new Date(), { reason: "snap" });

    const charsCall = (db.collectionMocks["characters"].updateMany as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(charsCall.countryId).toBe("UK");
  });
});

describe("resolveParliamentaryNoConfidenceVote — passed-branch refactor regression", () => {
  const motions = [
    { countryId: "UK", votesFor: 350, votesAgainst: 200, totalSeats: 650 },
    { countryId: "CA", votesFor: 164, votesAgainst: 121, totalSeats: 343 },
  ] as const;

  it.each(motions)("vacates the Prime Minister for a passing $countryId motion", async (motion) => {
    const { countryId, votesFor, votesAgainst, totalSeats } = motion;
    const voteId = new ObjectId();
    const targetPmId = new ObjectId();
    // Pass/fail is decided by the seat-weighted recompute of the votes map.
    const ayeNppId = new ObjectId();
    const nayNppId = new ObjectId();
    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      findOne: vi.fn().mockResolvedValue({
        _id: voteId,
        countryId,
        status: "active",
        votesFor,
        votesAgainst,
        votes: { [`npp_${ayeNppId.toString()}`]: "aye", [`npp_${nayNppId.toString()}`]: "nay" },
        targetPmCharacterId: targetPmId,
      }),
      findOneAndUpdate: vi.fn().mockResolvedValue({
        _id: voteId,
        countryId,
        status: "passed",
      }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue({
        _id: countryId,
        status: "formed",
        pmCharacterId: targetPmId,
        totalSeats,
      }),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["gameState"] = {
      ...db.collection("gameState"),
      findOne: vi.fn().mockResolvedValue({ _id: "current", currentTurn: 100 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          { nppId: ayeNppId, isNPP: true, countryId, officeType: "commons", seatsHeld: votesFor },
          {
            nppId: nayNppId,
            isNPP: true,
            countryId,
            officeType: "commons",
            seatsHeld: votesAgainst,
          },
        ]),
        sort: vi.fn().mockReturnThis(),
        project: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["cabinetMembers"] = {
      ...db.collection("cabinetMembers"),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["ukCabinetCooldowns"] = {
      ...db.collection("ukCabinetCooldowns"),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["characters"] = {
      ...db.collection("characters"),
      findOne: vi.fn().mockResolvedValue({ _id: targetPmId, userId: new ObjectId() }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["npps"] = {
      ...db.collection("npps"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    const now = new Date("2026-04-21T12:00:00Z");
    await resolveParliamentaryNoConfidenceVote(db as unknown as Db, countryId, voteId, now);

    expect(db.collectionMocks["noConfidenceVotes"].findOneAndUpdate).toHaveBeenCalledWith(
      { _id: voteId, status: "active" },
      { $set: { status: "passed", closedAt: now, updatedAt: now, votesFor, votesAgainst } }
    );

    const updateCalls = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls;
    const unformCall = updateCalls.find((c) => c[1].$set?.status === "pending");
    expect(unformCall).toBeDefined();
    expect(unformCall![1].$set).toMatchObject({
      status: "pending",
      pmCharacterId: null,
      pmName: null,
      formationType: null,
      coalitionId: null,
      coalitionPartyIds: null,
      activeVoteId: null,
      collapsedAt: now,
      formedAt: null,
      formedTurn: null,
      pmVacancyDeadlineTurn: 100 + 96,
    });
    expect(db.collectionMocks["cabinetMembers"].deleteMany).toHaveBeenCalledWith({
      countryId,
    });
    expect(db.collectionMocks["characters"].updateMany).toHaveBeenCalledWith(
      { "currentOffice.type": "primeMinister", countryId },
      { $set: { currentOffice: null, updatedAt: now } }
    );
  });
});

describe("resetParliamentaryGovernmentAfterElection — else-branch refactor regression", () => {
  it("preserves existing fields when taking the no-sitting-PM branch", async () => {
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue({
        _id: "UK",
        status: "pending",
        pmCharacterId: null,
        cycle: 1,
        createdAt: new Date("2020-01-01"),
      }),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["gameState"] = {
      ...db.collection("gameState"),
      findOne: vi.fn().mockResolvedValue({ _id: "current", currentTurn: 200 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
        sort: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["pmAppointmentVotes"] = {
      ...db.collection("pmAppointmentVotes"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["cabinetMembers"] = {
      ...db.collection("cabinetMembers"),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["ukCabinetCooldowns"] = {
      ...db.collection("ukCabinetCooldowns"),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["characters"] = {
      ...db.collection("characters"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["npps"] = {
      ...db.collection("npps"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    const now = new Date("2026-04-21T12:00:00Z");
    await resetParliamentaryGovernmentAfterElection(db as unknown as Db, "UK", now);

    const updates = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls;
    const cycleUpsert = updates.find((c) => c[1].$set?.cycle === 2);
    expect(cycleUpsert).toBeDefined();
    expect(cycleUpsert![1].$set).toMatchObject({
      cycle: 2,
      status: "pending",
      pmCharacterId: null,
      pmName: null,
      formationType: null,
      lostMajority: false,
      coalitionId: null,
      coalitionPartyIds: null,
      activeVoteId: null,
      collapsedAt: null,
      formedAt: null,
      formedTurn: null,
      pmVacancyDeadlineTurn: 200 + 96,
    });
    expect(cycleUpsert![2]).toEqual({ upsert: true });
  });
});

describe("updateSeatCountsOnly", () => {
  it("refreshes the chamber while preserving the sitting PM and governing party", async () => {
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue({
        _id: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        pmName: "Sitting PM",
        governingPartyId: "2",
        cycle: 5,
      }),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          { party: "1", seatsHeld: 340, officeType: "commons", countryId: "UK" },
          { party: "2", seatsHeld: 200, officeType: "commons", countryId: "UK" },
        ]),
        sort: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];

    const now = new Date("2026-04-22T12:00:00Z");
    await updateSeatCountsOnly(db as unknown as Db, "UK", now);

    const call = (db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>)
      .mock.calls[0];
    expect(call[0]).toEqual({ _id: "UK" });
    const update = call[1].$set;
    expect(update.cycle).toBe(6);
    expect(update.seatsByParty).toEqual({ "1": 340, "2": 200 });
    expect(update.governingPartyId).toBe("2");
    expect(update.updatedAt).toEqual(now);

    // PM fields untouched
    expect(update.pmCharacterId).toBeUndefined();
    expect(update.pmName).toBeUndefined();
    expect(update.status).toBeUndefined();
    expect(update.collapsedAt).toBeUndefined();
    expect(update.pmVacancyDeadlineTurn).toBeUndefined();
  });

  it("is a no-op when governmentFormations record does not exist", async () => {
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue(null),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    await updateSeatCountsOnly(db as unknown as Db, "US", new Date());
    expect(db.collectionMocks["governmentFormations"].updateOne).not.toHaveBeenCalled();
  });
});

describe("updateParliamentaryGovernmentSeats — auto-seed when doc missing", () => {
  it("creates a pending governmentFormations doc from config when none exists", async () => {
    // Live IE Dáil seats: FF (2) plurality, no majority.
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue(null),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 0, upsertedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          { party: "2", seatsHeld: 68, officeType: "dail", countryId: "IE" },
          { party: "1", seatsHeld: 32, officeType: "dail", countryId: "IE" },
          { party: "3", seatsHeld: 30, officeType: "dail", countryId: "IE" },
        ]),
        sort: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];

    await updateParliamentaryGovernmentSeats(db as unknown as Db, "IE");

    const call = (db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>)
      .mock.calls[0];
    expect(call, "expected an upsert of the missing governmentFormations doc").toBeDefined();
    expect(call[0]).toEqual({ _id: "IE" });
    const set = call[1].$set;
    expect(set).toMatchObject({
      _id: "IE",
      countryId: "IE",
      cycle: 1,
      status: "pending",
      formationType: null,
      lostMajority: false,
      pmCharacterId: null,
      pmName: null,
      coalitionId: null,
      coalitionPartyIds: null,
      // Config-derived (COUNTRY_CONFIGS.IE): 160-seat Dáil, 81 majority.
      majorityThreshold: 81,
      totalSeats: 160,
      activeVoteId: null,
      formedAt: null,
      formedTurn: null,
      collapsedAt: null,
    });
    // Live seat snapshot + plurality party computed at seed time.
    expect(set.seatsByParty).toEqual({ "2": 68, "1": 32, "3": 30 });
    expect(set.governingPartyId).toBe("2");
    expect(call[2]).toEqual({ upsert: true });
  });
});

describe("openConfidenceMotionForIncumbent", () => {
  function setupConfidenceMocks(opts: {
    govDoc: Record<string, unknown> | null;
    pmStillHoldsSeat: boolean;
  }) {
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue(opts.govDoc),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      findOne: vi
        .fn()
        .mockResolvedValue(opts.pmStillHoldsSeat ? { _id: new ObjectId(), party: "1" } : null),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["pmAppointmentVotes"] = {
      ...db.collection("pmAppointmentVotes"),
      findOne: vi.fn().mockResolvedValue(null),
      insertOne: vi.fn().mockImplementation(async (doc) => ({
        insertedId: doc._id ?? new ObjectId(),
      })),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["characters"] = {
      ...db.collection("characters"),
      findOne: vi
        .fn()
        .mockResolvedValue(
          opts.govDoc?.pmCharacterId
            ? { _id: opts.govDoc.pmCharacterId, userId: new ObjectId() }
            : null
        ),
    } as MockDb["collectionMocks"][string];
  }

  it("opens a confidence motion when incumbent retained seat", async () => {
    const pmId = new ObjectId();
    setupConfidenceMocks({
      govDoc: {
        _id: "UK",
        status: "formed",
        pmCharacterId: pmId,
        pmName: "Sitting PM",
        formationType: "majority",
        governingPartyId: "1",
        coalitionId: null,
        coalitionPartyIds: null,
      },
      pmStillHoldsSeat: true,
    });

    const now = new Date("2026-04-22T12:00:00Z");
    const { createNotifications } = await import("@/lib/notifications");
    vi.mocked(createNotifications).mockClear();
    const result = await openConfidenceMotionForIncumbent(db as unknown as Db, "UK", now);

    expect(result.opened).toBe(true);
    expect(result.voteId).toBeDefined();
    expect(createNotifications).toHaveBeenCalled();
    const notif = vi.mocked(createNotifications).mock.calls[0][0][0];
    expect(notif.title).toBe("Prime Minister Confidence Motion");

    const insertedDoc = (
      db.collectionMocks["pmAppointmentVotes"].insertOne as ReturnType<typeof vi.fn>
    ).mock.calls[0][0];
    expect(insertedDoc).toMatchObject({
      countryId: "UK",
      nomineeCharacterId: pmId,
      nomineeName: "Sitting PM",
      nomineePartyId: "1",
      formationType: "majority",
      coalitionId: null,
      coalitionPartyIds: null,
      isConfidenceMotion: true,
      status: "active",
      openedAt: now,
      votesFor: 0,
      votesAgainst: 0,
      votes: {},
    });
    // closesAt = now + 24h
    expect(insertedDoc.closesAt.getTime()).toBe(now.getTime() + 24 * 3_600_000);
  });

  it("returns opened:false when incumbent lost their seat", async () => {
    setupConfidenceMocks({
      govDoc: {
        _id: "UK",
        status: "formed",
        pmCharacterId: new ObjectId(),
        pmName: "PM",
      },
      pmStillHoldsSeat: false,
    });

    const result = await openConfidenceMotionForIncumbent(db as unknown as Db, "UK", new Date());
    expect(result.opened).toBe(false);
    expect(result.reason).toBe("incumbent-lost-seat");
    expect(db.collectionMocks["pmAppointmentVotes"].insertOne).not.toHaveBeenCalled();
  });

  it("returns opened:false when no sitting PM (pmCharacterId null)", async () => {
    setupConfidenceMocks({
      govDoc: { _id: "UK", status: "pending", pmCharacterId: null },
      pmStillHoldsSeat: false,
    });
    const result = await openConfidenceMotionForIncumbent(db as unknown as Db, "UK", new Date());
    expect(result.opened).toBe(false);
    expect(result.reason).toBe("no-incumbent");
  });

  it("returns opened:false when gov is not in formed status", async () => {
    setupConfidenceMocks({
      govDoc: {
        _id: "UK",
        status: "pending",
        pmCharacterId: new ObjectId(),
        pmName: "PM",
      },
      pmStillHoldsSeat: true,
    });
    const result = await openConfidenceMotionForIncumbent(db as unknown as Db, "UK", new Date());
    expect(result.opened).toBe(false);
    expect(result.reason).toBe("gov-not-formed");
  });

  it("returns opened:false when no gov record exists", async () => {
    setupConfidenceMocks({ govDoc: null, pmStillHoldsSeat: false });
    const result = await openConfidenceMotionForIncumbent(db as unknown as Db, "US", new Date());
    expect(result.opened).toBe(false);
    expect(result.reason).toBe("no-incumbent");
  });

  it("returns opened:false when a confidence motion is already active", async () => {
    const pmId = new ObjectId();
    setupConfidenceMocks({
      govDoc: {
        _id: "UK",
        status: "formed",
        pmCharacterId: pmId,
        pmName: "Sitting PM",
        formationType: "majority",
        governingPartyId: "1",
      },
      pmStillHoldsSeat: true,
    });
    db.collectionMocks["pmAppointmentVotes"] = {
      ...db.collectionMocks["pmAppointmentVotes"],
      findOne: vi.fn().mockResolvedValue({ _id: new ObjectId(), isConfidenceMotion: true }),
    } as MockDb["collectionMocks"][string];

    const result = await openConfidenceMotionForIncumbent(db as unknown as Db, "UK", new Date());
    expect(result.opened).toBe(false);
    expect(result.reason).toBe("already-active");
    expect(db.collectionMocks["pmAppointmentVotes"].insertOne).not.toHaveBeenCalled();
  });
});

describe("resolveParliamentaryAppointmentVote — confidence motion failure", () => {
  const voteId = new ObjectId();
  const pmId = new ObjectId();

  function setupMotionFailureMocks(opts: { alternativePassed: boolean }) {
    db.collectionMocks["pmAppointmentVotes"] = {
      ...db.collection("pmAppointmentVotes"),
      findOne: vi.fn().mockImplementation(async (filter: Record<string, unknown>) => {
        // Check status filter FIRST — the alternative-check query has both
        // _id (as $ne) AND status: "passed", so filter._id would match too.
        if (filter.status === "passed") {
          return opts.alternativePassed
            ? { _id: new ObjectId(), countryId: "UK", status: "passed" }
            : null;
        }
        if (filter._id) {
          return {
            _id: voteId,
            countryId: "UK",
            status: "active",
            votesFor: 200,
            votesAgainst: 300, // fails
            nomineeCharacterId: pmId,
            nomineeName: "Sitting PM",
            nomineePartyId: "1",
            formationType: "majority",
            coalitionId: null,
            coalitionPartyIds: null,
            isConfidenceMotion: true,
            votes: {},
          };
        }
        return null;
      }),
      findOneAndUpdate: vi.fn().mockResolvedValue({
        _id: voteId,
        countryId: "UK",
        status: "failed",
      }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue({
        _id: "UK",
        status: "formed",
        pmCharacterId: pmId,
      }),
      updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["gameState"] = {
      ...db.collection("gameState"),
      findOne: vi.fn().mockResolvedValue({ _id: "current", currentTurn: 100 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["cabinetMembers"] = {
      ...db.collection("cabinetMembers"),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["ukCabinetCooldowns"] = {
      ...db.collection("ukCabinetCooldowns"),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["characters"] = {
      ...db.collection("characters"),
      findOne: vi.fn().mockResolvedValue({ _id: pmId, userId: new ObjectId() }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["npps"] = {
      ...db.collection("npps"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
        sort: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];
  }

  it.each([
    { reason: "lost their lower-house seat", seat: null },
    { reason: "changed parties", seat: { party: "2" } },
  ])("rejects a member-filed nomination when its nominee $reason", async ({ seat }) => {
    setupMotionFailureMocks({ alternativePassed: false });
    const vote = {
      _id: voteId,
      countryId: "JP",
      status: "active",
      votes: {},
      nomineeCharacterId: pmId,
      nomineeName: "Nominee",
      nomineePartyId: "1",
      nominationMode: "member",
      formationType: "minority",
      coalitionId: null,
      coalitionPartyIds: null,
    };
    db.collectionMocks["pmAppointmentVotes"].findOne.mockResolvedValue(vote);
    db.collectionMocks["electedOfficials"].findOneAndUpdate.mockResolvedValue(seat);
    const { computeParliamentaryGovernmentTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeParliamentaryGovernmentTally).mockResolvedValueOnce({
      votesFor: 10,
      votesAgainst: 0,
      voteByParty: [],
    });
    await resolveParliamentaryAppointmentVote(db as unknown as Db, "JP", voteId, new Date(), {
      lowerOfficeType: "shugiin",
      jointSittingOfficeTypes: ["shugiin"],
      config: {},
    } as never);
    expect(db.collectionMocks["pmAppointmentVotes"].findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: voteId, status: "active" }),
      expect.objectContaining({ $set: expect.objectContaining({ status: "failed" }) })
    );
  });

  it("empty confidence motion (0-0) does not vacate the incumbent", async () => {
    const { computeParliamentaryGovernmentTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeParliamentaryGovernmentTally).mockResolvedValueOnce({
      votesFor: 0,
      votesAgainst: 0,
      voteByParty: [],
    });
    setupMotionFailureMocks({ alternativePassed: false });

    await resolveParliamentaryAppointmentVote(db as unknown as Db, "UK", voteId, new Date());

    const govUpdateCalls = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls;
    const unformCall = govUpdateCalls.find((c) => c[1].$set?.status === "pending");
    expect(unformCall).toBeUndefined();
  });

  it("fails confidence motion with a nay majority and no alternative passed → vacates PM", async () => {
    const { computeParliamentaryGovernmentTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeParliamentaryGovernmentTally).mockResolvedValueOnce({
      votesFor: 200,
      votesAgainst: 300,
      voteByParty: [],
    });
    setupMotionFailureMocks({ alternativePassed: false });

    const now = new Date("2026-04-22T12:00:00Z");
    await resolveParliamentaryAppointmentVote(db as unknown as Db, "UK", voteId, now);

    const govUpdateCalls = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls;
    const unformCall = govUpdateCalls.find((c) => c[1].$set?.status === "pending");
    expect(unformCall).toBeDefined();
    expect(unformCall![1].$set).toMatchObject({
      status: "pending",
      pmCharacterId: null,
      pmName: null,
      collapsedAt: now,
      pmVacancyDeadlineTurn: 100 + 96,
    });
  });

  it("fails confidence motion but an alternative already passed → does NOT vacate", async () => {
    const { computeParliamentaryGovernmentTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeParliamentaryGovernmentTally).mockResolvedValueOnce({
      votesFor: 200,
      votesAgainst: 300,
      voteByParty: [],
    });
    setupMotionFailureMocks({ alternativePassed: true });

    await resolveParliamentaryAppointmentVote(db as unknown as Db, "UK", voteId, new Date());

    const govUpdateCalls = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls;
    const unformCall = govUpdateCalls.find((c) => c[1].$set?.status === "pending");
    expect(unformCall).toBeUndefined();
  });
});

describe("resolveParliamentaryNoConfidenceVote — VONC-fail cancels parallel appointment votes", () => {
  it("when VONC fails, cancels active pmAppointmentVotes for the country and notifies nominees", async () => {
    const voteId = new ObjectId();
    const targetPmId = new ObjectId();
    const nomineeId = new ObjectId();

    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      findOne: vi.fn().mockResolvedValue({
        _id: voteId,
        countryId: "UK",
        status: "active",
        votesFor: 200,
        votesAgainst: 300, // fails
        targetPmCharacterId: targetPmId,
      }),
      findOneAndUpdate: vi.fn().mockResolvedValue({
        _id: voteId,
        countryId: "UK",
        status: "failed",
      }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["pmAppointmentVotes"] = {
      ...db.collection("pmAppointmentVotes"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            _id: new ObjectId(),
            countryId: "UK",
            status: "active",
            nomineeCharacterId: nomineeId,
          },
        ]),
      }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi
        .fn()
        .mockResolvedValue({ _id: "UK", status: "formed", pmCharacterId: targetPmId }),
      updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    const nomineeUserId = new ObjectId();
    const pmUserId = new ObjectId();
    db.collectionMocks["characters"] = {
      ...db.collection("characters"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([{ _id: nomineeId, userId: nomineeUserId }]),
      }),
      findOne: vi.fn().mockImplementation(async (filter: Record<string, unknown>) => {
        const id = filter._id as ObjectId | undefined;
        if (!id) return null;
        if (id.toString() === targetPmId.toString()) {
          return { _id: targetPmId, userId: pmUserId };
        }
        if (id.toString() === nomineeId.toString()) {
          return { _id: nomineeId, userId: nomineeUserId };
        }
        return null;
      }),
    } as MockDb["collectionMocks"][string];

    const { createNotifications } = await import("@/lib/notifications");
    const now = new Date();
    await resolveParliamentaryNoConfidenceVote(db as unknown as Db, "UK", voteId, now);

    expect(db.collectionMocks["pmAppointmentVotes"].updateMany).toHaveBeenCalledWith(
      { countryId: "UK", status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    );

    const batched = vi.mocked(createNotifications).mock.calls.flatMap((call) => call[0]);
    const cancelNotif = batched.find((n) => String(n.title).includes("Cancelled"));
    expect(cancelNotif).toBeDefined();
  });
});

describe("resolveParliamentaryNoConfidenceVote — premiership vacated before the motion closed", () => {
  it("cancels the motion and leaves replacement appointments alone", async () => {
    const voteId = new ObjectId();
    const targetPmId = new ObjectId();
    const nomineeId = new ObjectId();

    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      findOne: vi.fn().mockResolvedValue({
        _id: voteId,
        countryId: "UK",
        status: "active",
        votesFor: 150,
        votesAgainst: 38,
        votes: {},
        targetPmCharacterId: targetPmId,
      }),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      findOneAndUpdate: vi.fn(),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue({
        _id: "UK",
        status: "pending",
        pmCharacterId: null,
        majorityThreshold: 326,
        totalSeats: 650,
      }),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["pmAppointmentVotes"] = {
      ...db.collection("pmAppointmentVotes"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            _id: new ObjectId(),
            countryId: "UK",
            status: "active",
            nomineeCharacterId: nomineeId,
          },
        ]),
      }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];

    const now = new Date("2026-11-02T20:00:00Z");
    await resolveParliamentaryNoConfidenceVote(db as unknown as Db, "UK", voteId, now);

    expect(db.collectionMocks["noConfidenceVotes"].updateOne).toHaveBeenCalledWith(
      { _id: voteId, status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    );
    expect(db.collectionMocks["pmAppointmentVotes"].updateMany).not.toHaveBeenCalled();
    expect(db.collectionMocks["governmentFormations"].updateOne).not.toHaveBeenCalled();
  });
});

describe("noConfidenceMotionCarries — chamber majority, not majority of votes cast", () => {
  it("ticket-1137: 215 aye / 0 nay does not carry a 625-seat chamber (threshold 313)", () => {
    expect(
      noConfidenceMotionCarries({
        votesFor: 215,
        votesAgainst: 0,
        majorityThreshold: 313,
        totalSeats: 625,
      })
    ).toBe(false);
  });

  it("carries when the ayes reach the chamber threshold", () => {
    expect(
      noConfidenceMotionCarries({
        votesFor: 313,
        votesAgainst: 0,
        majorityThreshold: 313,
        totalSeats: 625,
      })
    ).toBe(true);
  });

  it("treats abstentions and unvoted seats as support for the government", () => {
    expect(
      noConfidenceMotionCarries({
        votesFor: 312,
        votesAgainst: 1,
        majorityThreshold: 313,
        totalSeats: 625,
      })
    ).toBe(false);
  });

  it("derives the threshold from totalSeats when majorityThreshold is missing", () => {
    expect(noConfidenceMotionCarries({ votesFor: 215, votesAgainst: 0, totalSeats: 625 })).toBe(
      false
    );
    expect(noConfidenceMotionCarries({ votesFor: 313, votesAgainst: 0, totalSeats: 625 })).toBe(
      true
    );
  });

  it("falls back to a strict majority of votes cast when the chamber size is unknown", () => {
    expect(noConfidenceMotionCarries({ votesFor: 215, votesAgainst: 0 })).toBe(true);
    expect(noConfidenceMotionCarries({ votesFor: 0, votesAgainst: 0 })).toBe(false);
  });
});

describe("resolveParliamentaryNoConfidenceVote — ticket-1137 minority motion must not unseat", () => {
  it("does not vacate the PM on 215 aye / 0 nay against a 313 threshold", async () => {
    const voteId = new ObjectId();
    const targetPmId = new ObjectId();
    const ayeNppId = new ObjectId();

    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      findOne: vi.fn().mockResolvedValue({
        _id: voteId,
        countryId: "UK",
        status: "active",
        votesFor: 215,
        votesAgainst: 0,
        votes: { [`npp_${ayeNppId.toString()}`]: "aye" },
        targetPmCharacterId: targetPmId,
      }),
      findOneAndUpdate: vi
        .fn()
        .mockResolvedValue({ _id: voteId, countryId: "UK", status: "failed" }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue({
        _id: "UK",
        status: "formed",
        pmCharacterId: targetPmId,
        majorityThreshold: 313,
        totalSeats: 625,
        seatsByParty: { "1": 364, "2": 215, "3": 37, "6": 9 },
      }),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            nppId: ayeNppId,
            isNPP: true,
            countryId: "UK",
            officeType: "commons",
            seatsHeld: 215,
          },
        ]),
        sort: vi.fn().mockReturnThis(),
        project: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["pmAppointmentVotes"] = {
      ...db.collection("pmAppointmentVotes"),
      find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["characters"] = {
      ...db.collection("characters"),
      findOne: vi.fn().mockResolvedValue({ _id: targetPmId, userId: new ObjectId() }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
        project: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];

    const now = new Date("2026-08-18T18:00:00Z");
    await resolveParliamentaryNoConfidenceVote(db as unknown as Db, "UK", voteId, now);

    const claim = (
      db.collectionMocks["noConfidenceVotes"].findOneAndUpdate as ReturnType<typeof vi.fn>
    ).mock.calls[0];
    expect(claim[1].$set.status).toBe("failed");

    const updateCalls = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls;
    expect(updateCalls.find((c) => c[1].$set?.status === "pending")).toBeUndefined();
  });
});

describe("checkAppointmentEligibility minority bids vs an existing majority", () => {
  // UK Commons: 650 seats, majority 326, minority floor ceil(650 * 0.1538) = 100.
  // Set up officials so party "1" controls a clear majority (500 seats) and party "2"
  // sits comfortably above the minority floor (110 seats). The eligibility gate must
  // still return formationType="minority" for party 2's chair — the chamber gets to
  // vote the proposal down, the bid is not suppressed up front.
  const UK_MAJORITY_THRESHOLD = 326;
  const chairId = new ObjectId();

  function withCommonsSeats(seats: Record<string, number>) {
    const officials = Object.entries(seats).flatMap(([partyId, count]) =>
      Array.from({ length: count }, () => ({
        countryId: "UK",
        officeType: "commons",
        party: partyId,
      }))
    );

    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue(officials),
      }),
      countDocuments: vi.fn().mockImplementation((filter: Record<string, unknown>) => {
        const partyFilter = (filter as { party?: string | { $in: string[] } }).party;
        const wanted =
          partyFilter == null
            ? null
            : typeof partyFilter === "string"
              ? new Set([partyFilter])
              : new Set(partyFilter.$in);
        const count = officials.filter((o) => wanted == null || wanted.has(o.party)).length;
        return Promise.resolve(count);
      }),
    } as MockDb["collectionMocks"][string];
  }

  it("party chair below the majority but above the minority floor is eligible even when another party holds a majority", async () => {
    withCommonsSeats({ "1": 500, "2": 110 });
    db.collectionMocks["politicalParties"] = {
      ...db.collection("politicalParties"),
      findOne: vi.fn().mockResolvedValue({ sequentialId: 2, countryId: "UK", chairId }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["coalitions"] = {
      ...db.collection("coalitions"),
      findOne: vi.fn().mockResolvedValue(null),
    } as MockDb["collectionMocks"][string];

    const result = await checkAppointmentEligibility(
      db as unknown as Db,
      "UK",
      chairId,
      UK_MAJORITY_THRESHOLD
    );

    expect(result).toEqual({
      eligible: true,
      formationType: "minority",
      coalitionId: null,
      coalitionPartyIds: null,
      qualifyingPartyIds: [2],
    });
  });

  it("coalition chair below the majority but above the minority floor is eligible even when another party holds a majority", async () => {
    withCommonsSeats({ "1": 500, "2": 60, "3": 60 });
    db.collectionMocks["politicalParties"] = {
      ...db.collection("politicalParties"),
      findOne: vi.fn().mockResolvedValue(null),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["coalitions"] = {
      ...db.collection("coalitions"),
      findOne: vi.fn().mockResolvedValue({
        sequentialId: 7,
        countryId: "UK",
        chairCharacterId: chairId,
        members: [{ partySequentialId: 2 }, { partySequentialId: 3 }],
      }),
    } as MockDb["collectionMocks"][string];

    const result = await checkAppointmentEligibility(
      db as unknown as Db,
      "UK",
      chairId,
      UK_MAJORITY_THRESHOLD
    );

    expect(result).toEqual({
      eligible: true,
      formationType: "minority",
      coalitionId: 7,
      coalitionPartyIds: ["2", "3"],
      qualifyingPartyIds: [2, 3],
    });
  });

  it("a party chair below the minority floor stays ineligible regardless of the majority landscape", async () => {
    withCommonsSeats({ "1": 500, "2": 99 });
    db.collectionMocks["politicalParties"] = {
      ...db.collection("politicalParties"),
      findOne: vi.fn().mockResolvedValue({ sequentialId: 2, countryId: "UK", chairId }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["coalitions"] = {
      ...db.collection("coalitions"),
      findOne: vi.fn().mockResolvedValue(null),
    } as MockDb["collectionMocks"][string];

    const result = await checkAppointmentEligibility(
      db as unknown as Db,
      "UK",
      chairId,
      UK_MAJORITY_THRESHOLD
    );

    expect(result).toEqual({ eligible: false });
  });

  it("a party chair with their own majority is still classified as majority, not minority", async () => {
    withCommonsSeats({ "1": 326, "2": 200 });
    db.collectionMocks["politicalParties"] = {
      ...db.collection("politicalParties"),
      findOne: vi.fn().mockResolvedValue({ sequentialId: 1, countryId: "UK", chairId }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["coalitions"] = {
      ...db.collection("coalitions"),
      findOne: vi.fn().mockResolvedValue(null),
    } as MockDb["collectionMocks"][string];

    const result = await checkAppointmentEligibility(
      db as unknown as Db,
      "UK",
      chairId,
      UK_MAJORITY_THRESHOLD
    );

    expect(result).toMatchObject({ eligible: true, formationType: "majority" });
  });

  it("a party chair who also chairs a qualifying coalition nominates for the whole coalition", async () => {
    // SNP (2) clears the minority floor alone, but its chair also chairs the
    // SNP + Plaid Cymru (3) + Sinn Fein (4) coalition: partner MPs must be
    // nominable, so the coalition path wins over the party-only one.
    withCommonsSeats({ "1": 300, "2": 200, "3": 20, "4": 10 });
    db.collectionMocks["politicalParties"] = {
      ...db.collection("politicalParties"),
      findOne: vi.fn().mockResolvedValue({ sequentialId: 2, countryId: "UK", chairId }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["coalitions"] = {
      ...db.collection("coalitions"),
      findOne: vi.fn().mockResolvedValue({
        sequentialId: 9,
        countryId: "UK",
        chairCharacterId: chairId,
        members: [{ partySequentialId: 2 }, { partySequentialId: 3 }, { partySequentialId: 4 }],
      }),
    } as MockDb["collectionMocks"][string];

    const result = await checkAppointmentEligibility(
      db as unknown as Db,
      "UK",
      chairId,
      UK_MAJORITY_THRESHOLD
    );

    expect(result).toEqual({
      eligible: true,
      formationType: "minority",
      coalitionId: 9,
      coalitionPartyIds: ["2", "3", "4"],
      qualifyingPartyIds: [2, 3, 4],
    });
  });

  it("a party chair whose chaired coalition does not qualify falls back to the party-only bid", async () => {
    withCommonsSeats({ "1": 300, "2": 200, "3": 0 });
    db.collectionMocks["politicalParties"] = {
      ...db.collection("politicalParties"),
      findOne: vi.fn().mockResolvedValue({ sequentialId: 2, countryId: "UK", chairId }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["coalitions"] = {
      ...db.collection("coalitions"),
      findOne: vi.fn().mockResolvedValue({
        sequentialId: 9,
        countryId: "UK",
        chairCharacterId: chairId,
        // Lead party is not the chair's own and holds no seats.
        members: [{ partySequentialId: 3 }],
      }),
    } as MockDb["collectionMocks"][string];

    const result = await checkAppointmentEligibility(
      db as unknown as Db,
      "UK",
      chairId,
      UK_MAJORITY_THRESHOLD
    );

    expect(result).toEqual({
      eligible: true,
      formationType: "minority",
      coalitionId: null,
      coalitionPartyIds: null,
      qualifyingPartyIds: [2],
    });
  });
});

describe("appointPrimeMinister — same-holder announce guard", () => {
  function setupAppointMocks(priorPmCharacterId: ObjectId | null) {
    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi
        .fn()
        .mockResolvedValue(
          priorPmCharacterId ? { _id: "UK", pmCharacterId: priorPmCharacterId } : null
        ),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["gameState"] = {
      ...db.collection("gameState"),
      findOne: vi.fn().mockResolvedValue({ _id: "current", currentTurn: 100 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["characters"] = {
      ...db.collection("characters"),
      findOne: vi.fn().mockResolvedValue({ _id: new ObjectId(), party: "LAB" }),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["npps"] = {
      ...db.collection("npps"),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];
    db.collectionMocks["ukCabinetCooldowns"] = {
      ...db.collection("ukCabinetCooldowns"),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    } as MockDb["collectionMocks"][string];
  }

  it("does not announce when re-appointing the sitting PM", async () => {
    const pmId = new ObjectId();
    setupAppointMocks(pmId);
    const { appointPrimeMinister } = await import("./parliamentaryGovernment");
    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    vi.mocked(sendCountryGameEvent).mockClear();
    await appointPrimeMinister(db as unknown as Db, "UK", pmId, null, "Same PM", new Date());
    expect(sendCountryGameEvent).not.toHaveBeenCalled();
  });

  it("renews a sitting NPP leader without reinstalling confidence", async () => {
    const pmId = new ObjectId();
    setupAppointMocks(null);
    db.collectionMocks.governmentFormations.findOne.mockResolvedValue({
      _id: "UK",
      pmCharacterId: null,
      pmNppId: pmId,
    });
    db.collection("countryState").findOne.mockResolvedValue({
      ...seedCountryStateFromConfig("UK", new Date(), "1991-default"),
      hasLeaderConfidenceModel: true,
    });
    db.collectionMocks.npps.findOne.mockResolvedValue({ _id: pmId, party: "LAB" });
    const confidence = await import("@/lib/turn/rulingPartyConfidence");
    const renew = vi.spyOn(confidence, "renewLeaderMandate").mockResolvedValue({} as never);
    const install = vi.spyOn(confidence, "installNewLeader").mockResolvedValue({} as never);
    try {
      const { appointPrimeMinister } = await import("./parliamentaryGovernment");
      await appointPrimeMinister(db as unknown as Db, "UK", null, pmId, "Same NPP PM", new Date());
      expect(renew).toHaveBeenCalledWith(
        expect.anything(),
        "UK",
        { kind: "npp", id: pmId },
        expect.anything(),
        "LAB",
        100
      );
      expect(install).not.toHaveBeenCalled();
    } finally {
      renew.mockRestore();
      install.mockRestore();
    }
  });

  it("contains optional telemetry reads when a preset was already supplied", async () => {
    const pmId = new ObjectId();
    const outgoingId = new ObjectId();
    setupAppointMocks(outgoingId);
    // An existing runtime state needs no preset recovery from the unavailable clock.
    db.collection("countryState");
    db.collectionMocks.countryState.findOne.mockResolvedValue(
      seedCountryStateFromConfig("UK", new Date(), "1991-default")
    );
    db.collectionMocks.gameState.findOne.mockRejectedValue(
      new Error("Telemetry clock unavailable")
    );
    db.collectionMocks.characters.findOne.mockImplementation(async (filter, options) => {
      if (options?.projection?.careerHistory === 1 && filter._id?.equals(outgoingId))
        throw new Error("Telemetry holder unavailable");
      return { _id: pmId, party: "LAB" };
    });
    const { appointPrimeMinister } = await import("./parliamentaryGovernment");
    await expect(
      appointPrimeMinister(
        db as unknown as Db,
        "UK",
        pmId,
        null,
        "New PM",
        new Date(),
        "1991-default"
      )
    ).resolves.toBeUndefined();
    expect(db.collectionMocks.characters.updateOne).toHaveBeenCalled();
  });

  it("announces when appointing a genuinely new PM", async () => {
    setupAppointMocks(new ObjectId());
    const { appointPrimeMinister } = await import("./parliamentaryGovernment");
    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    vi.mocked(sendCountryGameEvent).mockClear();
    await appointPrimeMinister(
      db as unknown as Db,
      "UK",
      new ObjectId(),
      null,
      "New PM",
      new Date()
    );
    expect(sendCountryGameEvent).toHaveBeenCalledTimes(1);
  });
});

describe("autoVoteNPPsForNoConfidence — ticket-1137 NPP benches vote the party line", () => {
  it("keeps a 364-seat NPP government alive against a whipped 215-seat opposition bloc", async () => {
    const voteId = new ObjectId();
    const targetPmId = new ObjectId();
    const govNppId = new ObjectId();
    const oppNppId = new ObjectId();
    const govKey = `npp_${govNppId.toString()}`;
    const oppKey = `npp_${oppNppId.toString()}`;

    // Mutable vote doc so the auto-vote pass and the resolver read the same
    // record, the way they do against a real collection.
    const voteDoc: {
      _id: ObjectId;
      countryId: string;
      status: string;
      votesFor: number;
      votesAgainst: number;
      votes: Record<string, "aye" | "nay">;
      targetPmCharacterId: ObjectId;
    } = {
      _id: voteId,
      countryId: "UK",
      status: "active",
      votesFor: 215, // opposition bloc, already whipped in
      votesAgainst: 0,
      votes: { [oppKey]: "aye" },
      targetPmCharacterId: targetPmId,
    };

    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      findOne: vi.fn().mockImplementation(async () => voteDoc),
      updateOne: vi
        .fn()
        .mockImplementation(
          async (
            filter: Record<string, unknown>,
            update: { $set?: Record<string, unknown>; $inc?: Record<string, number> }
          ) => {
            // Honour the `$exists: false` guard so an existing vote is never
            // overwritten, exactly as Mongo would.
            for (const [key, cond] of Object.entries(filter)) {
              if (!key.startsWith("votes.")) continue;
              const nppKey = key.slice("votes.".length);
              if (
                (cond as { $exists?: boolean }).$exists === false &&
                voteDoc.votes[nppKey] !== undefined
              ) {
                return { matchedCount: 0, modifiedCount: 0 };
              }
            }
            for (const [key, value] of Object.entries(update.$set ?? {})) {
              if (key.startsWith("votes.")) {
                voteDoc.votes[key.slice("votes.".length)] = value as "aye" | "nay";
              }
            }
            for (const [key, value] of Object.entries(update.$inc ?? {})) {
              if (key === "votesFor") voteDoc.votesFor += value;
              if (key === "votesAgainst") voteDoc.votesAgainst += value;
            }
            return { matchedCount: 1, modifiedCount: 1 };
          }
        ),
      findOneAndUpdate: vi
        .fn()
        .mockResolvedValue({ _id: voteId, countryId: "UK", status: "failed" }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue({
        _id: "UK",
        status: "formed",
        pmCharacterId: targetPmId,
        governingPartyId: "1",
        coalitionId: null,
        coalitionPartyIds: null,
        majorityThreshold: 313,
        totalSeats: 625,
        seatsByParty: { "1": 364, "2": 215 },
      }),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    } as MockDb["collectionMocks"][string];

    const officials = [
      {
        nppId: govNppId,
        isNPP: true,
        countryId: "UK",
        officeType: "commons",
        party: "1",
        seatsHeld: 364,
      },
      {
        nppId: oppNppId,
        isNPP: true,
        countryId: "UK",
        officeType: "commons",
        party: "2",
        seatsHeld: 215,
      },
    ];
    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue(officials),
        sort: vi.fn().mockReturnThis(),
        project: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];

    // No whip on the government benches: the opposition whipped, the
    // government did not. That is the prod scenario.
    db.collectionMocks["billWhips"] = {
      ...db.collection("billWhips"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([{ partyId: "2", direction: "for", audience: "npp" }]),
        sort: vi.fn().mockReturnThis(),
        project: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["pmAppointmentVotes"] = {
      ...db.collection("pmAppointmentVotes"),
      find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["characters"] = {
      ...db.collection("characters"),
      findOne: vi.fn().mockResolvedValue({ _id: targetPmId, userId: new ObjectId() }),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
        project: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];

    const now = new Date("2026-08-19T18:00:00Z");
    await resolveParliamentaryNoConfidenceVote(db as unknown as Db, "UK", voteId, now);

    // Government benches auto-voted to keep the government; the whipped
    // opposition vote was left exactly as the whip set it.
    expect(voteDoc.votes[govKey]).toBe("nay");
    expect(voteDoc.votes[oppKey]).toBe("aye");

    const claim = (
      db.collectionMocks["noConfidenceVotes"].findOneAndUpdate as ReturnType<typeof vi.fn>
    ).mock.calls[0];
    expect(claim[1].$set.status).toBe("failed");
    expect(claim[1].$set.votesFor).toBe(215);
    expect(claim[1].$set.votesAgainst).toBe(364);

    const updateCalls = (
      db.collectionMocks["governmentFormations"].updateOne as ReturnType<typeof vi.fn>
    ).mock.calls;
    expect(updateCalls.find((c) => c[1].$set?.status === "pending")).toBeUndefined();
  });

  it("lets a later whip override the auto-cast default", async () => {
    const voteId = new ObjectId();
    const govNppId = new ObjectId();
    const govKey = `npp_${govNppId.toString()}`;

    const voteDoc = {
      _id: voteId,
      countryId: "UK",
      status: "active",
      votesFor: 0,
      votesAgainst: 0,
      votes: { [govKey]: "aye" } as Record<string, "aye" | "nay">,
    };

    db.collectionMocks["noConfidenceVotes"] = {
      ...db.collection("noConfidenceVotes"),
      findOne: vi.fn().mockResolvedValue(voteDoc),
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["governmentFormations"] = {
      ...db.collection("governmentFormations"),
      findOne: vi.fn().mockResolvedValue({
        _id: "UK",
        governingPartyId: "1",
        coalitionId: null,
        coalitionPartyIds: null,
      }),
    } as MockDb["collectionMocks"][string];

    db.collectionMocks["electedOfficials"] = {
      ...db.collection("electedOfficials"),
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            nppId: govNppId,
            isNPP: true,
            countryId: "UK",
            officeType: "commons",
            party: "1",
            seatsHeld: 364,
          },
        ]),
        sort: vi.fn().mockReturnThis(),
        project: vi.fn().mockReturnThis(),
      }),
    } as MockDb["collectionMocks"][string];

    await autoVoteNPPsForNoConfidence(db as unknown as Db, "UK", voteId);

    // The whipped "aye" survives: auto-voting never writes over a recorded vote.
    expect(voteDoc.votes[govKey]).toBe("aye");
    expect(db.collectionMocks["noConfidenceVotes"].updateOne).not.toHaveBeenCalled();
  });
});

describe("UK prime minister loses Commons seat", () => {
  function seedHolder(npp = false) {
    const id = new ObjectId();
    db.collection("governmentFormations").findOne.mockResolvedValue({
      _id: "UK",
      status: "formed",
      cycle: 3,
      pmCharacterId: npp ? null : id,
      pmNppId: npp ? id : null,
      pmName: "Former MP",
      governingPartyId: "1",
      formationType: "majority",
    });
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 200 });
    db.collection("characters").findOne.mockResolvedValue({ _id: id });
    return id;
  }
  it.each([false, true])(
    "vacates a seatless holder and cancels stale votes (NPP=%s)",
    async (npp) => {
      seedHolder(npp);
      await updateParliamentaryGovernmentSeats(db as unknown as Db, "UK");
      expect(db.collectionMocks.governmentFormations.updateOne).toHaveBeenCalledWith(
        { _id: "UK" },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: "pending",
            pmCharacterId: null,
            pmNppId: null,
            pmVacancyDeadlineTurn: 296,
          }),
        })
      );
      expect(db.collectionMocks.cabinetMembers.deleteMany).toHaveBeenCalledWith({
        countryId: "UK",
      });
      expect(db.collectionMocks.pmAppointmentVotes.updateMany).toHaveBeenCalledWith(
        { countryId: "UK", status: "active" },
        expect.objectContaining({ $set: expect.objectContaining({ status: "cancelled" }) })
      );
    }
  );
  it("does not retain a seatless player PM after an election", async () => {
    seedHolder();
    await resetParliamentaryGovernmentAfterElection(
      db as unknown as Db,
      "UK",
      new Date("2026-09-17")
    );
    expect(db.collectionMocks.governmentFormations.updateOne).toHaveBeenCalledWith(
      { _id: "UK" },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "pending",
          pmCharacterId: null,
          pmVacancyDeadlineTurn: 296,
        }),
      })
    );
  });
  it("retains the PM who still holds a Commons seat", async () => {
    seedHolder();
    db.collection("electedOfficials").findOne.mockResolvedValue({ _id: new ObjectId() });
    await updateParliamentaryGovernmentSeats(db as unknown as Db, "UK");
    expect(db.collection("cabinetMembers").deleteMany).not.toHaveBeenCalled();
  });
  it("retains an NPP PM who still holds a Commons seat", async () => {
    const id = seedHolder(true);
    db.collection("electedOfficials").findOne.mockResolvedValue({ _id: new ObjectId() });
    await updateParliamentaryGovernmentSeats(db as unknown as Db, "UK");
    expect(db.collectionMocks.electedOfficials.findOne).toHaveBeenCalledWith(
      { countryId: "UK", officeType: "commons", nppId: id, isNPP: true },
      { projection: { _id: 1 } }
    );
    expect(db.collection("cabinetMembers").deleteMany).not.toHaveBeenCalled();
  });
});
