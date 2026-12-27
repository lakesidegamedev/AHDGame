import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db, Document } from "mongodb";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { processNppMortality } from "@/lib/npp/mortality";
import type { NPP } from "@/lib/db/types/npp";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";

vi.mock("@/lib/news", () => ({ createSystemNewsPost: vi.fn().mockResolvedValue(undefined) }));

vi.mock("@/lib/nppAutonomy/featureFlag", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/nppAutonomy/featureFlag")>();
  return { ...mod, nppAutonomyAtLeast: vi.fn() };
});

function npp(over: Partial<NPP> = {}): NPP {
  return {
    _id: new ObjectId(),
    name: "Test NPP",
    countryId: "CA",
    homeState: "CA_SK",
    party: "23",
    currentOffice: { type: "provincialLegislature", state: "CA_SK", seatsHeld: 18 },
    birthYear: 1900,
    gender: "male",
    ethnicity: "white",
    politicalInfluence: 10,
    favorability: 50,
    policies: { economic: 0, social: 0 },
    personality: { loyalty: 50, ambition: 50, stubbornness: 40 },
    generatedAt: new Date(),
    retiredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as NPP;
}

describe("NPP succession carries recorded ballots to the successor's seat", () => {
  let db: MockDb;
  const dead = npp();
  const successor = npp({ _id: new ObjectId(), name: "Dmitri Melanson", birthYear: 1975 });
  const oldKey = `npp_${dead._id.toHexString()}`;
  const newKey = `npp_${successor._id.toHexString()}`;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
    db = createMockDb();
    db.collection("npps");
    db.collectionMocks["npps"].find.mockReturnValue({
      project: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([dead]),
      }),
    });
  });

  function seedOpenBills(collection: "bills" | "stateBills", id: ObjectId) {
    const coll = db.collection(collection);
    coll.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: id } as Document]),
    });
    return coll;
  }

  it("renames the retired NPP's ballots on open state and national bills", async () => {
    const stateBillId = new ObjectId();
    const billId = new ObjectId();
    const stateBills = seedOpenBills("stateBills", stateBillId);
    const bills = seedOpenBills("bills", billId);

    await processNppMortality(db as unknown as Db, {
      now: new Date("2026-12-27T19:39:00Z"),
      year: 2027,
      rng: () => 0, // certain death
      mintReplacement: () => Promise.resolve(successor),
    });

    expect(stateBills.bulkWrite).toHaveBeenCalled();
    type Op = { updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> } };
    const stateOps = stateBills.bulkWrite.mock.calls.flatMap((call: unknown[]) => call[0] as Op[]);
    expect(stateOps).toContainEqual({
      updateOne: {
        filter: { _id: stateBillId, [`votes.${newKey}`]: { $exists: false } },
        update: { $rename: { [`votes.${oldKey}`]: `votes.${newKey}` } },
      },
    });
    expect(stateOps).toContainEqual({
      updateOne: {
        filter: {
          _id: stateBillId,
          [`votes.${newKey}`]: { $exists: true },
          [`votes.${oldKey}`]: { $exists: true },
        },
        update: { $unset: { [`votes.${oldKey}`]: "" } },
      },
    });
    expect(stateOps).toContainEqual({
      updateOne: {
        filter: { _id: stateBillId, [`overrideVotes.${newKey}`]: { $exists: false } },
        update: { $rename: { [`overrideVotes.${oldKey}`]: `overrideVotes.${newKey}` } },
      },
    });

    expect(bills.bulkWrite).toHaveBeenCalled();
    const billOps = bills.bulkWrite.mock.calls.flatMap((call: unknown[]) => call[0] as Op[]);
    for (const field of ["votes", "otherChamberVotes", "vetoOverrideVotes"]) {
      expect(billOps).toContainEqual({
        updateOne: {
          filter: { _id: billId, [`${field}.${newKey}`]: { $exists: false } },
          update: { $rename: { [`${field}.${oldKey}`]: `${field}.${newKey}` } },
        },
      });
    }
  });

  it("searches both chamber maps of any bill that recorded the retired NPP's ballot", async () => {
    const stateBillId = new ObjectId();
    const stateBills = seedOpenBills("stateBills", stateBillId);
    seedOpenBills("bills", new ObjectId());

    await processNppMortality(db as unknown as Db, {
      now: new Date("2026-12-27T19:39:00Z"),
      year: 2027,
      rng: () => 0,
      mintReplacement: () => Promise.resolve(successor),
    });

    const filters = stateBills.find.mock.calls.map((call: unknown[]) => call[0]);
    expect(filters).toContainEqual({ [`votes.${oldKey}`]: { $exists: true } });
    expect(filters).toContainEqual({ [`overrideVotes.${oldKey}`]: { $exists: true } });
  });
});
