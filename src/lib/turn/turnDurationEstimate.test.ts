import { describe, expect, it } from "vitest";
import { estimateTurnDurationMs } from "./turnDurationEstimate";

describe("estimateTurnDurationMs", () => {
  it("uses the median of successful samples", () => {
    expect(
      estimateTurnDurationMs([
        { success: true, durationMs: 20_000 },
        { success: true, durationMs: 22_000 },
        { success: true, durationMs: 24_000 },
        { success: true, durationMs: 240_000 },
        { success: false, durationMs: 5_000 },
      ])
    ).toBe(23_000);
  });

  it("returns null without usable samples", () => {
    expect(estimateTurnDurationMs([])).toBeNull();
    expect(estimateTurnDurationMs([{ success: false, durationMs: 20_000 }])).toBeNull();
  });
});
