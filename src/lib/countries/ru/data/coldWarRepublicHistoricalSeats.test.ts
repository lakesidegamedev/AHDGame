import { describe, expect, it } from "vitest";
import { buildColdWarRepublicHistoricalSeats } from "./coldWarRepublicHistoricalSeats";
import { buildColdWarRepublicRepresentation } from "./coldWarRepublicPresets";

describe.each(["1953-default", "1979-default"] as const)("%s Union republic seats", (preset) => {
  it("fills both chambers with the existing party convention", () => {
    const seats = buildColdWarRepublicHistoricalSeats(preset);
    expect(seats).toHaveLength(preset === "1953-default" ? 20 : 16);
    for (const row of buildColdWarRepublicRepresentation(preset)) {
      for (const [office, total] of [
        ["supremeSovietDeputy", row.unionSeats],
        ["nationalitiesDeputy", row.nationalitiesSeats],
      ] as const) {
        const group = seats.filter((seat) => seat.state === row.id && seat.officeType === office);
        expect(group.reduce((sum, seat) => sum + (seat.seatsHeld ?? 0), 0)).toBe(total);
        expect(group.find((seat) => seat.party === "su_cpsu")?.seatsHeld).toBe(
          Math.round(total * 0.75)
        );
      }
    }
  });
});
