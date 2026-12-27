import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { addEarmarkRider } from "./addEarmarkRider";

const mocks = vi.hoisted(() => ({
  getCurrentTurn: vi.fn(async () => 42),
  createSystemNewsPost: vi.fn(async () => undefined),
  afterCommit: vi.fn(async (_db: unknown, fn: () => Promise<void>) => {
    await fn();
  }),
  unboundDb: vi.fn((db: unknown) => db),
}));

vi.mock("@/lib/turn/currentTurn", () => ({
  getCurrentTurn: mocks.getCurrentTurn,
}));
vi.mock("@/lib/news", () => ({
  createSystemNewsPost: mocks.createSystemNewsPost,
}));
vi.mock("@/lib/db/sessionDb", () => ({
  afterCommit: mocks.afterCommit,
  unboundDb: mocks.unboundDb,
}));

function makeDb(options: {
  bill: Record<string, unknown> | null;
  leaderRole?: string | null;
  modifiedCount?: number;
  stateExists?: boolean;
}) {
  const bills = {
    findOne: vi.fn(async () => options.bill),
    updateOne: vi.fn(async () => ({
      matchedCount: options.modifiedCount ?? 1,
      modifiedCount: options.modifiedCount ?? 1,
    })),
  };
  const congressLeaders = {
    findOne: vi.fn(async () => (options.leaderRole ? { role: options.leaderRole } : null)),
  };
  const states = {
    findOne: vi.fn(async (query: { _id?: string; countryId?: string }) =>
      options.stateExists === false
        ? null
        : { _id: query._id ?? "OH", countryId: query.countryId ?? "US" }
    ),
  };
  const db = {
    collection: vi.fn((name: string) => {
      if (name === "bills") return bills;
      if (name === "congressLeaders") return congressLeaders;
      if (name === "states") return states;
      throw new Error(`Unexpected collection: ${name}`);
    }),
  } as unknown as Db;
  return { db, bills, congressLeaders, states };
}

describe("addEarmarkRider command", () => {
  const billId = new ObjectId();
  const sponsorId = new ObjectId();
  const otherCharId = new ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects non-leadership non-sponsor callers with 403", async () => {
    const { db, bills } = makeDb({
      bill: {
        _id: billId,
        title: "FY2027 Omnibus",
        countryId: "US",
        category: "appropriations",
        status: "active",
        sponsorId,
        supplyStatement: { proposedTotal: 1_000_000 },
        earmarkRiders: [],
      },
      leaderRole: null,
    });

    const result = await addEarmarkRider({
      db,
      billId: billId.toHexString(),
      character: { _id: otherCharId, name: "Backbencher", party: "1" },
      input: { stateId: "TX", category: "infrastructure", amountLocal: 10_000 },
    });

    expect(result.status).toBe(403);
    expect(bills.updateOne).not.toHaveBeenCalled();
    expect(mocks.createSystemNewsPost).not.toHaveBeenCalled();
  });

  it("rejects closed/enacted bills with 409", async () => {
    const { db, bills } = makeDb({
      bill: {
        _id: billId,
        title: "Signed Bill",
        status: "signed",
        sponsorId,
        supplyStatement: { proposedTotal: 1_000_000 },
      },
      leaderRole: "speaker_of_the_house",
    });

    const result = await addEarmarkRider({
      db,
      billId: billId.toHexString(),
      character: { _id: sponsorId, name: "Speaker", party: "1" },
      input: { stateId: "TX", category: "infrastructure", amountLocal: 10_000 },
    });

    expect(result.status).toBe(409);
    expect(bills.updateOne).not.toHaveBeenCalled();
  });

  it("allows majority whip to attach a rider atomically and posts system news", async () => {
    const { db, bills } = makeDb({
      bill: {
        _id: billId,
        title: "FY2027 Omnibus",
        countryId: "US",
        category: "appropriations",
        status: "active",
        sponsorId,
        supplyStatement: { proposedTotal: 1_000_000 },
      },
      leaderRole: "majority_whip_house",
      modifiedCount: 1,
    });

    const result = await addEarmarkRider({
      db,
      billId: billId.toHexString(),
      character: { _id: otherCharId, name: "Rep. Whip", party: "2" },
      input: { stateId: "OH", category: "transit", amountLocal: 25_000 },
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      totalEarmarkLocal: 25_000,
      billTotalSpendingLocal: 1_000_000,
      fiscalHawkPenalty: 5,
    });
    expect(bills.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: billId,
        $or: [{ earmarkRiders: { $exists: false } }, { earmarkRiders: { $size: 0 } }],
      }),
      expect.objectContaining({
        $push: expect.objectContaining({
          earmarkRiders: expect.objectContaining({
            stateId: "OH",
            category: "transit",
            amountLocal: 25_000,
            addedByCharacterId: otherCharId.toHexString(),
            addedByPartyId: "2",
            addedAtTurn: 42,
          }),
        }),
      })
    );
    expect(mocks.afterCommit).toHaveBeenCalledTimes(1);
    expect(mocks.createSystemNewsPost).toHaveBeenCalledTimes(1);
  });

  it("fails closed with 409 when a concurrent update changes rider count", async () => {
    const { db } = makeDb({
      bill: {
        _id: billId,
        title: "FY2027 Omnibus",
        countryId: "US",
        category: "appropriations",
        status: "proposed",
        sponsorId,
        supplyStatement: { proposedTotal: 1_000_000 },
        earmarkRiders: [
          {
            id: "existing",
            stateId: "CA",
            category: "water",
            amountLocal: 20_000,
            addedByCharacterId: sponsorId.toHexString(),
            addedByPartyId: "1",
            addedAtTurn: 41,
          },
        ],
      },
      modifiedCount: 0,
    });

    const result = await addEarmarkRider({
      db,
      billId: billId.toHexString(),
      character: { _id: sponsorId, name: "Sponsor", party: "1" },
      input: { stateId: "TX", category: "energy", amountLocal: 20_000 },
    });

    expect(result.status).toBe(409);
    expect(mocks.createSystemNewsPost).not.toHaveBeenCalled();
  });

  it("enforces the 5% total cap against existing riders", async () => {
    const { db, bills } = makeDb({
      bill: {
        _id: billId,
        title: "FY2027 Omnibus",
        countryId: "US",
        category: "appropriations",
        status: "proposed",
        sponsorId,
        supplyStatement: { proposedTotal: 1_000_000 },
        earmarkRiders: [
          {
            id: "existing",
            stateId: "CA",
            category: "water",
            amountLocal: 40_000,
            addedByCharacterId: sponsorId.toHexString(),
            addedByPartyId: "1",
            addedAtTurn: 41,
          },
        ],
      },
    });

    const result = await addEarmarkRider({
      db,
      billId: billId.toHexString(),
      character: { _id: sponsorId, name: "Sponsor", party: "1" },
      input: { stateId: "TX", category: "energy", amountLocal: 15_000 },
    });

    expect(result.status).toBe(409);
    expect(result.body).toMatchObject({ code: "CAP_EXCEEDED" });
    expect(bills.updateOne).not.toHaveBeenCalled();
  });

  it("rejects foreign stateId and sponsor edits on active floor bills", async () => {
    const foreignStateDb = makeDb({
      bill: {
        _id: billId,
        title: "FY2027 Omnibus",
        countryId: "US",
        category: "appropriations",
        status: "active",
        sponsorId,
        supplyStatement: { proposedTotal: 1_000_000 },
      },
      leaderRole: "majority_whip_house",
      stateExists: false,
    });

    const badState = await addEarmarkRider({
      db: foreignStateDb.db,
      billId: billId.toHexString(),
      character: { _id: otherCharId, name: "Rep. Whip", party: "2" },
      input: { stateId: "BY", category: "transit", amountLocal: 25_000 },
    });
    expect(badState.status).toBe(400);
    expect(foreignStateDb.bills.updateOne).not.toHaveBeenCalled();

    const sponsorActiveDb = makeDb({
      bill: {
        _id: billId,
        title: "FY2027 Omnibus",
        countryId: "US",
        category: "appropriations",
        status: "active",
        sponsorId,
        supplyStatement: { proposedTotal: 1_000_000 },
      },
      leaderRole: null,
    });
    const sponsorOnActive = await addEarmarkRider({
      db: sponsorActiveDb.db,
      billId: billId.toHexString(),
      character: { _id: sponsorId, name: "Sponsor", party: "1" },
      input: { stateId: "TX", category: "transit", amountLocal: 25_000 },
    });
    expect(sponsorOnActive.status).toBe(403);
    expect(sponsorActiveDb.bills.updateOne).not.toHaveBeenCalled();
  });
});
