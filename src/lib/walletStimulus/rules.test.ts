import { describe, expect, it } from "vitest";
import { walletStimulusStages } from "./rules";

const launch = Date.parse("2027-01-01T00:00:00Z");
const hour = 60 * 60 * 1000;

describe("Wallet stimulus windows", () => {
  it.each([
    [-1, ["upcoming", "upcoming", "upcoming"]],
    [0, ["available", "upcoming", "upcoming"]],
    [71 * hour + (hour - 1), ["available", "upcoming", "upcoming"]],
    [72 * hour, ["expired", "available", "upcoming"]],
    [144 * hour, ["expired", "expired", "available"]],
    [216 * hour, ["expired", "expired", "expired"]],
  ] as const)("sets the stage states at %d ms from launch", (elapsed, expected) => {
    expect(walletStimulusStages(launch, launch + elapsed, []).map((s) => s.status)).toEqual(
      expected
    );
  });

  it("remembers a claimed stage after its window and offers later stages independently", () => {
    const stages = walletStimulusStages(launch, launch + 144 * hour, [1]);
    expect(stages.map((s) => s.status)).toEqual(["claimed", "expired", "available"]);
    expect(stages.map((s) => s.amountAnchor)).toEqual([25_000_000, 50_000_000, 75_000_000]);
    expect(stages.reduce((total, stage) => total + stage.amountAnchor, 0)).toBe(150_000_000);
  });
});
