import { describe, expect, it } from "vitest";
import { KEEP_DAILY, KEEP_WEEKLY, keptName, keptTurn, turnsToDrop } from "./keptWorldRules";

describe("kept worlds", () => {
  it("reads the turn back from a file name and ignores other files", () => {
    expect(keptTurn(keptName(1062))).toBe(1062);
    expect(keptTurn("live-1062.world.77.partial")).toBeNull();
    expect(keptTurn("live-.world")).toBeNull();
    expect(keptTurn("notes.txt")).toBeNull();
  });

  it("keeps a week of daily copies, then one a week", () => {
    const daily = Array.from({ length: 120 }, (_, day) => 1000 + day * 24);
    const dropped = new Set(turnsToDrop(daily));
    const kept = daily.filter((turn) => !dropped.has(turn));
    expect(kept.slice(-KEEP_DAILY)).toEqual(daily.slice(-KEEP_DAILY));
    expect(kept).toHaveLength(KEEP_DAILY + KEEP_WEEKLY);
  });

  it("settles: what it kept yesterday it does not regret today", () => {
    let kept: number[] = [];
    for (let day = 0; day < 200; day++) {
      kept.push(1000 + day * 24);
      const dropped = new Set(turnsToDrop(kept));
      kept = kept.filter((turn) => !dropped.has(turn));
    }
    expect(kept).toHaveLength(KEEP_DAILY + KEEP_WEEKLY);
  });

  it("drops nothing while there are few", () => {
    expect(turnsToDrop([5, 29, 53])).toEqual([]);
  });
});
