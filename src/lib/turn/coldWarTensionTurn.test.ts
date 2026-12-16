import type { Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { processColdWarTensionTurn } from "./coldWarTensionTurn";
import { runTensionTurn } from "@/lib/coldwar/tension";
import { livingVietnamAsLegacyState } from "@/lib/livingConflict/vietnamCompat";
import { listNuclearPrograms } from "@/lib/db/collections/nuclearPrograms";

vi.mock("@/lib/livingConflict/vietnamCompat", () => ({ livingVietnamAsLegacyState: vi.fn() }));
vi.mock("@/lib/db/collections/nuclearPrograms", () => ({ listNuclearPrograms: vi.fn() }));
vi.mock("@/lib/coldwar/tension", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/coldwar/tension")>();
  return { ...actual, runTensionTurn: vi.fn() };
});

describe("processColdWarTensionTurn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(livingVietnamAsLegacyState).mockResolvedValue({ level: 1 } as never);
    vi.mocked(listNuclearPrograms).mockResolvedValue([
      { _id: "US", warheads: 600 },
      { _id: "CN", warheads: 614 },
    ] as never);
    vi.mocked(runTensionTurn).mockResolvedValue({ value: 68.5 } as never);
  });

  function worldDb() {
    const db = createMockDb();
    db.collection("crises").countDocuments.mockResolvedValue(6);
    db.collection("conflicts").find.mockReturnValue({
      toArray: async () => [
        {
          _id: "war",
          sideA: { countries: ["US"] },
          sideB: { countries: ["CN"] },
          intensity: 70,
          limitedWarSinceTurn: 436,
        },
      ],
    } as never);
    return db;
  }

  it("runs the turn from the shared live standing-pressure snapshot", async () => {
    const db = worldDb();
    const gameState = {};

    await processColdWarTensionTurn(db as unknown as Db, 436, gameState);

    expect(db.collection("conflicts").bulkWrite).not.toHaveBeenCalled();
    expect(db.collection("crises").countDocuments).toHaveBeenCalledWith({ status: "active" });
    expect(runTensionTurn).toHaveBeenCalledWith(db, 436, {
      escalationLevel: 1,
      activeCrises: 6,
      totalWarheads: 1214,
      nuclearWarIntensity: 70,
      nuclearWarCount: 1,
      nuclearWarMinimumPressure: 48,
      otherWarIntensity: 0,
    });
  });

  it("adds bloc-pair floors from 2027, read from alignments and embargoes", async () => {
    const db = worldDb();
    db.collection("countryAlignments");
    db.collection("tradeEmbargoes");
    db.collectionMocks.countryAlignments!.find.mockReturnValue({
      toArray: async () => [
        { entityId: "BR", shares: { WASHINGTON: 20, BEIJING: 10 }, nonAligned: 70 },
      ],
    } as never);
    db.collectionMocks.tradeEmbargoes!.find.mockReturnValue({
      toArray: async () => [
        { sourceCountry: "US", targetCountry: "BR" },
        { sourceCountry: "US", targetCountry: "BR" },
      ],
    } as never);

    await processColdWarTensionTurn(db as unknown as Db, 900, {
      currentYear: 2027,
    });

    const floors = vi.mocked(runTensionTurn).mock.calls[0][3];
    // A nuclear war across the US-China pair, one embargo pair against the middle.
    expect(floors).toEqual({
      "us-cn": 30 + 70 * 0.25 + 15,
      "us-nonAligned": 10 + 1.5,
      "cn-nonAligned": 8,
    });
  });
});
