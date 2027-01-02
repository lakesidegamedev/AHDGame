import { describe, expect, it } from "vitest";
import { fullEmbargoPairs } from "./fullEmbargoPairs";

const lane = (sourceCountry: string, targetCountry: string, extra = {}) => ({
  sourceCountry,
  targetCountry,
  commodity: "all",
  direction: "both" as const,
  mode: "block" as const,
  createdTurn: 10,
  ...extra,
});

describe("fullEmbargoPairs", () => {
  it("dates a pair from the lane that closed the second direction", () => {
    expect(
      fullEmbargoPairs(
        [
          lane("US", "CN", { direction: "export", createdTurn: 5 }),
          lane("CN", "US", { direction: "export", createdTurn: 12 }),
          lane("US", "CN", { createdTurn: 30 }),
        ],
        40
      )
    ).toEqual([{ countries: ["US", "CN"], sinceTurn: 12 }]);
  });

  it("ignores one-way, single-good and lapsed embargoes", () => {
    expect(
      fullEmbargoPairs(
        [
          lane("US", "CN", { direction: "export" }),
          lane("US", "BR", { commodity: "oil" }),
          lane("UK", "RU", { expiresTurn: 20 }),
        ],
        21
      )
    ).toEqual([]);
  });
});
