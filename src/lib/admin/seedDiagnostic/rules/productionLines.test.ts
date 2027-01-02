import { describe, expect, it } from "vitest";
import { unknownProductionLines } from "./productionLines";

describe("unknownProductionLines", () => {
  it("catches a resource name written where a recipe belongs", () => {
    const lines = [
      { sectorType: "extraction", strategyId: "oil", sectors: 3 },
      { sectorType: "extraction", strategyId: "oil_gas", sectors: 5 },
      { sectorType: "retail", strategyId: null, sectors: 9 },
    ];
    expect(unknownProductionLines(lines)).toEqual([lines[0]]);
  });
});
