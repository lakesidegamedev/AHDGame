import { describe, expect, it } from "vitest";
import { VACANT_MINISTRY_CAPACITY_PERCENT, ministryCapacityPercent } from "./vacantMinistry";

describe("ministry capacity", () => {
  const activeSeatIds = new Set(["health", "education"]);
  const heldSeatIds = new Set(["health"]);
  it("drops only for an appointable seat nobody holds", () => {
    expect(ministryCapacityPercent({ seatId: "health", activeSeatIds, heldSeatIds })).toBe(100);
    expect(ministryCapacityPercent({ seatId: "education", activeSeatIds, heldSeatIds })).toBe(
      VACANT_MINISTRY_CAPACITY_PERCENT
    );
    expect(ministryCapacityPercent({ seatId: "not_this_era", activeSeatIds, heldSeatIds })).toBe(
      100
    );
  });
});
