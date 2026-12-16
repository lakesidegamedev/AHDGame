import type { Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { livingVietnamAsLegacyState } from "@/lib/livingConflict/vietnamCompat";
import { listNuclearPrograms } from "@/lib/db/collections/nuclearPrograms";
import { getConflictsCollection, listActiveConflicts } from "@/lib/db/collections/conflicts";
import { readStandingPressureSnapshot, syncLimitedWarPressureClocks } from "./standingPressure";

vi.mock("@/lib/livingConflict/vietnamCompat", () => ({ livingVietnamAsLegacyState: vi.fn() }));
vi.mock("@/lib/livingConflict/vietnamCompat", () => ({ livingVietnamAsLegacyState: vi.fn() }));
vi.mock("@/lib/db/collections/nuclearPrograms", () => ({ listNuclearPrograms: vi.fn() }));
vi.mock("@/lib/db/collections/conflicts", () => ({
  getConflictsCollection: vi.fn(),
  listActiveConflicts: vi.fn(),
}));

describe("readStandingPressureSnapshot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(livingVietnamAsLegacyState).mockResolvedValue({ level: 1 } as never);
    vi.mocked(listNuclearPrograms).mockResolvedValue([
      { _id: "US", warheads: 522 },
      { _id: "RU", warheads: 114 },
      { _id: "UK", warheads: 578 },
    ] as never);
    vi.mocked(listActiveConflicts).mockResolvedValue([
      {
        sideA: { countries: ["US"] },
        sideB: { countries: ["DD", "RU"] },
        intensity: 70,
      },
    ] as never);
  });

  it("resets the limited-war clock while hot and starts it when a war cools", async () => {
    const db = createMockDb();
    const conflicts = db.collection("conflicts");
    vi.mocked(getConflictsCollection).mockReturnValue(conflicts as never);
    conflicts.find.mockReturnValue({
      toArray: async () => [
        { _id: "hot", intensity: 85, limitedWarSinceTurn: 400 },
        { _id: "cool", intensity: 70 },
        { _id: "stable", intensity: 70, limitedWarSinceTurn: 420 },
      ],
    } as never);

    await syncLimitedWarPressureClocks(db as unknown as Db, 436);
    expect(conflicts.bulkWrite).toHaveBeenCalledWith([
      { updateOne: { filter: { _id: "hot" }, update: { $unset: { limitedWarSinceTurn: "" } } } },
      { updateOne: { filter: { _id: "cool" }, update: { $set: { limitedWarSinceTurn: 436 } } } },
    ]);
  });

  it("does not write unchanged limited-war clocks", async () => {
    const db = createMockDb();
    const conflicts = db.collection("conflicts");
    vi.mocked(getConflictsCollection).mockReturnValue(conflicts as never);
    conflicts.find.mockReturnValue({
      toArray: async () => [
        { _id: "hot", intensity: 85 },
        { _id: "cool", intensity: 70, limitedWarSinceTurn: 420 },
      ],
    } as never);

    await syncLimitedWarPressureClocks(db as unknown as Db, 436);

    expect(conflicts.bulkWrite).not.toHaveBeenCalled();
  });

  it("keeps Vietnam separate and counts every active crisis and live war", async () => {
    const db = createMockDb();
    db.collection("crises");
    db.collectionMocks.crises!.countDocuments.mockResolvedValue(6);

    const snapshot = await readStandingPressureSnapshot(db as unknown as Db);

    expect(db.collectionMocks.crises!.countDocuments).toHaveBeenCalledWith({ status: "active" });
    expect(snapshot.wars).toHaveLength(1);
    expect([...snapshot.nuclearCountries].sort()).toEqual(expect.arrayContaining(["US"]));
    expect({ ...snapshot, wars: undefined, nuclearCountries: undefined }).toEqual({
      wars: undefined,
      nuclearCountries: undefined,
      totalWarheads: 1214,
      warSummary: {
        nuclearWarIntensity: 70,
        otherWarIntensity: 0,
        activeWarCount: 1,
        nuclearWarCount: 1,
        nuclearWarMinimumPressure: 48,
      },
      pressures: {
        escalationLevel: 1,
        activeCrises: 6,
        totalWarheads: 1214,
        nuclearWarIntensity: 70,
        nuclearWarCount: 1,
        nuclearWarMinimumPressure: 48,
        otherWarIntensity: 0,
      },
    });
  });
});
