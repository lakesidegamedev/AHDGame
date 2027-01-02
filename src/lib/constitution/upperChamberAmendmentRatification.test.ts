import { ObjectId, type Db, type Filter } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bill } from "@/lib/db/types/legislation";
import type { StateBill } from "@/lib/db/types/stateBill";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { UpperChamberReformConfig } from "./upperChamberAmendment";
import {
  UPPER_CHAMBER_RATIFICATION_TURNS,
  openUpperChamberAmendmentRatification,
  recordUpperChamberAmendmentRatificationVote,
} from "./upperChamberAmendmentRatification";

const mocks = vi.hoisted(() => ({
  updateCountryState: vi.fn().mockResolvedValue({}),
  recordCountryEvent: vi.fn().mockResolvedValue(undefined),
  createSystemNewsPost: vi.fn().mockResolvedValue(undefined),
  notifySponsor: vi.fn().mockResolvedValue(undefined),
  states: [
    { _id: "CA_ON", population: 15_000_000 },
    { _id: "CA_QC", population: 9_000_000 },
    { _id: "CA_BC", population: 5_500_000 },
    { _id: "CA_AB", population: 4_700_000 },
    { _id: "CA_MB", population: 1_500_000 },
    { _id: "CA_SK", population: 1_200_000 },
    { _id: "CA_NS", population: 1_100_000 },
    { _id: "CA_NB", population: 850_000 },
    { _id: "CA_NL", population: 550_000 },
    { _id: "CA_PE", population: 180_000 },
  ],
}));

vi.mock("@/lib/countryState", () => ({
  updateCountryState: mocks.updateCountryState,
}));
vi.mock("@/lib/turn/history/recordCountryEvent", () => ({
  recordCountryEvent: mocks.recordCountryEvent,
}));
vi.mock("@/lib/news", () => ({ createSystemNewsPost: mocks.createSystemNewsPost }));
vi.mock("@/lib/turn/billLifecycle/lifecycleHelpers", () => ({
  notifySponsor: mocks.notifySponsor,
}));
vi.mock("@/lib/db/repositories/states", () => ({
  statesCollection: () => ({
    find: () => ({ toArray: async () => mocks.states }),
  }),
}));

const CONFIG: UpperChamberReformConfig = {
  electoralSystem: "fptp",
  seatAllocation: "equal_per_region",
  termYears: 6,
  classCount: 2,
  classGrouping: "by_region",
  classElectionIntervalTurns: 48,
  deadlockMode: "lower_house_override",
  suspensiveVetoTurns: 12,
};

const ALL_PROVINCES = mocks.states.map((state) => state._id as string);
const now = new Date("2040-01-01T00:00:00Z");

let db: MockDb;
let proposalId: ObjectId;

function proposal(): Bill {
  return {
    _id: proposalId,
    title: "An Elected Senate Amendment",
    summary: "Reform the Senate into an elected chamber.",
    countryId: "CA",
    status: "active",
    provisions: [{ type: "upper_chamber_reform", config: CONFIG }],
  } as unknown as Bill;
}

beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("bills");
  db.collection("stateBills");
  proposalId = new ObjectId();
});

describe("openUpperChamberAmendmentRatification", () => {
  it("opens one provincial ratification bill per province and moves the amendment to ratifying", async () => {
    db.collectionMocks.bills.updateOne.mockResolvedValue({ modifiedCount: 1 });

    const opened = await openUpperChamberAmendmentRatification(
      db as unknown as Db,
      proposal(),
      { _id: proposalId, status: "active" } as Filter<Bill>,
      {},
      100,
      now
    );

    expect(opened).toBe(true);
    expect(db.collectionMocks.bills.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: proposalId }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "ratifying",
          "upperChamberAmendment.config": CONFIG,
          "upperChamberAmendment.ratification": {
            stateIds: ALL_PROVINCES,
            votingEndsOnTurn: 100 + UPPER_CHAMBER_RATIFICATION_TURNS,
            votes: {},
          },
        }),
      })
    );

    const [stateBills] = db.collectionMocks.stateBills.insertMany.mock.calls[0];
    expect(stateBills).toHaveLength(10);
    expect(stateBills.map((bill: StateBill) => bill.stateId).sort()).toEqual(
      [...ALL_PROVINCES].sort()
    );
    for (const bill of stateBills as StateBill[]) {
      expect(bill).toMatchObject({
        countryId: "CA",
        upperChamberAmendmentId: proposalId,
        status: "active",
        votingEndsOnTurn: 100 + UPPER_CHAMBER_RATIFICATION_TURNS,
      });
    }
  });

  it("leaves the bill alone when the supermajority stage did not pass it", async () => {
    db.collectionMocks.bills.updateOne.mockResolvedValue({ modifiedCount: 0 });

    const opened = await openUpperChamberAmendmentRatification(
      db as unknown as Db,
      proposal(),
      { _id: proposalId, status: "active" } as Filter<Bill>,
      {},
      100,
      now
    );

    expect(opened).toBe(false);
    expect(db.collectionMocks.stateBills.insertMany).not.toHaveBeenCalled();
  });
});

describe("recordUpperChamberAmendmentRatificationVote", () => {
  function mockProposalWithVotes(votes: Record<string, "approved" | "rejected">) {
    db.collectionMocks.bills.findOneAndUpdate.mockResolvedValueOnce({
      ...proposal(),
      status: "ratifying",
      upperChamberAmendment: {
        config: CONFIG,
        ratification: {
          stateIds: ALL_PROVINCES,
          votingEndsOnTurn: 124,
          votes,
        },
      },
    });
  }

  function ballot(stateId: string): StateBill {
    return { stateId, upperChamberAmendmentId: proposalId } as StateBill;
  }

  it("ratifies once seven provinces holding half the population approve, and records the settlement", async () => {
    mockProposalWithVotes({
      CA_ON: "approved",
      CA_QC: "approved",
      CA_BC: "approved",
      CA_AB: "approved",
      CA_MB: "approved",
      CA_SK: "approved",
      CA_NS: "approved",
    });

    await recordUpperChamberAmendmentRatificationVote(
      db as unknown as Db,
      ballot("CA_NS"),
      "approved",
      124,
      now
    );

    expect(db.collectionMocks.bills.updateOne).toHaveBeenCalledWith(
      { _id: proposalId, status: "ratifying" },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "ratified",
          "upperChamberAmendment.ratification.decidedTurn": 124,
        }),
      })
    );
    expect(mocks.updateCountryState).toHaveBeenCalledTimes(1);
    const [dbArg, countryId, patch] = mocks.updateCountryState.mock.calls[0];
    expect(dbArg).toBe(db);
    expect(countryId).toBe("CA");
    expect(patch.upperChamberReform).toMatchObject({
      config: CONFIG,
      totalSeats: 105,
      ratifiedTurn: 124,
      billId: proposalId.toString(),
      title: "An Elected Senate Amendment",
    });
    const regionSeats = patch.upperChamberReform.regionSeats as Record<string, number>;
    expect(Object.values(regionSeats).reduce((sum, seats) => sum + seats, 0)).toBe(105);
    expect(regionSeats.CA_ON).toBe(Math.floor(105 / 10) + (105 % 10 > 0 ? 1 : 0));
    expect(mocks.recordCountryEvent).toHaveBeenCalledTimes(1);
    expect(mocks.createSystemNewsPost).toHaveBeenCalledTimes(1);
    expect(mocks.notifySponsor).toHaveBeenCalledWith(db, expect.any(Object), "ratified");
  });

  it("stays pending while the province count is short, even with the population majority", async () => {
    mockProposalWithVotes({
      CA_ON: "approved",
      CA_QC: "approved",
      CA_BC: "approved",
      CA_AB: "approved",
      CA_MB: "approved",
      CA_SK: "approved",
    });

    await recordUpperChamberAmendmentRatificationVote(
      db as unknown as Db,
      ballot("CA_SK"),
      "approved",
      110,
      now
    );

    expect(db.collectionMocks.bills.updateOne).not.toHaveBeenCalled();
    expect(mocks.updateCountryState).not.toHaveBeenCalled();
    expect(mocks.notifySponsor).not.toHaveBeenCalled();
  });

  it("fails the amendment once four provinces reject, without recording a settlement", async () => {
    mockProposalWithVotes({
      CA_MB: "rejected",
      CA_SK: "rejected",
      CA_NS: "rejected",
      CA_NB: "rejected",
    });

    await recordUpperChamberAmendmentRatificationVote(
      db as unknown as Db,
      ballot("CA_NB"),
      "rejected",
      118,
      now
    );

    expect(db.collectionMocks.bills.updateOne).toHaveBeenCalledWith(
      { _id: proposalId, status: "ratifying" },
      expect.objectContaining({
        $set: expect.objectContaining({ status: "failed" }),
      })
    );
    expect(mocks.updateCountryState).not.toHaveBeenCalled();
    expect(mocks.notifySponsor).toHaveBeenCalledWith(db, expect.any(Object), "failed");
  });
});
