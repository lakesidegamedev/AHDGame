import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { openTechGridCascadeChain, processCrisisChain } from "./crisisChain";
import {
  TECH_GRID_CASCADE_FAMILY,
  TECH_GRID_CASCADE_FROM_YEAR,
  TECH_GRID_CASCADE_UNTIL_YEAR,
} from "./rules/techGridCascade";
import type { Crisis } from "@/lib/db/types/crisis";

vi.mock("@/lib/turn/crisisTurn", () => ({
  announceCrisisStart: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/gameConfig/liveWorldSwitches", () => ({
  isLiveWorldSwitchOn: vi.fn().mockResolvedValue(false),
}));

import { announceCrisisStart } from "@/lib/turn/crisisTurn";

describe("techGridCascade chain", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses to start outside the 2020-2100 era window", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;

    const tooEarly = await openTechGridCascadeChain(db, 10, TECH_GRID_CASCADE_FROM_YEAR - 1);
    expect(tooEarly).toEqual({ started: false, reason: "outside_era_window", rung: 0 });

    const tooLate = await openTechGridCascadeChain(db, 10, TECH_GRID_CASCADE_UNTIL_YEAR + 1);
    expect(tooLate).toEqual({ started: false, reason: "outside_era_window", rung: 0 });
  });

  it("opens stage 1 idempotently and advances automatically through stages 2, 3, and 4", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;

    const opened = await openTechGridCascadeChain(db, 855, 2043);
    expect(opened.started).toBe(true);
    expect(opened.rung).toBe(1);
    expect(opened.crisisId).toBeTruthy();
    expect(vi.mocked(announceCrisisStart)).toHaveBeenCalledTimes(1);

    // Pressing again while running is a safe no-op.
    const second = await openTechGridCascadeChain(db, 856, 2043);
    expect(second).toEqual({ started: false, reason: "already_started", rung: 1 });

    // Walk rungs 1 -> 2 -> 3 -> 4 -> stop.
    const expectedKeys = [
      "tech_grid_cascade_solar_surge",
      "tech_grid_cascade_grid_collapse",
      "tech_grid_cascade_credit_freeze",
      "tech_grid_cascade_continental_shock",
    ];
    let turn = 861;
    for (let rung = 1; rung <= 4; rung++) {
      const active = (await memory
        .collection("crises")
        .findOne({ "chain.family": TECH_GRID_CASCADE_FAMILY, status: "active" })) as Crisis | null;
      expect(active).not.toBeNull();
      expect(active?.templateKey).toBe(expectedKeys[rung - 1]);
      expect(active?.chain?.rung).toBe(rung);

      await memory
        .collection("crises")
        .updateOne({ _id: active!._id as ObjectId }, { $set: { status: "resolved" } });

      const step = await processCrisisChain(db, [active!], turn, 2043);
      if (rung < 4) {
        expect(step.spawned).toBe(1);
      } else {
        expect(step.spawned).toBe(0);
      }
      turn += 10;
    }

    const totalDocs = await memory
      .collection("crises")
      .find({ "chain.family": TECH_GRID_CASCADE_FAMILY })
      .toArray();
    expect(totalDocs).toHaveLength(4);
  });
});
