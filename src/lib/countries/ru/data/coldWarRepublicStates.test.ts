import { describe, expect, it } from "vitest";
import { buildColdWarRepublicStates } from "./coldWarRepublicStates";
import {
  buildColdWarRepublicPreset,
  buildColdWarRepublicRepresentation,
} from "./coldWarRepublicPresets";
import { buildAuthoredColdWarEconomicSnapshot } from "./coldWarAuthoredEconomicSnapshot";

describe.each(["1953-default", "1979-default"] as const)("%s republic state inputs", (preset) => {
  it("preserves source population, reconciled GDP and distinct chamber allocations", () => {
    const states = buildColdWarRepublicStates(preset);
    const aggregate = buildColdWarRepublicPreset(preset);
    const representation = buildColdWarRepublicRepresentation(preset);
    const economic = buildAuthoredColdWarEconomicSnapshot(preset);
    expect(states).toHaveLength(5);
    expect(new Set(states.map((row) => row._id)).size).toBe(5);
    for (const state of states) {
      expect(state.countryId).toBe("RU");
      expect(state.population).toBe(aggregate.find((row) => row.id === state._id)?.population);
      expect(state.gdp).toBe(economic.regions.find((row) => row.id === state._id)?.gdp);
      expect(state.houseDistricts).toBe(
        representation.find((row) => row.id === state._id)?.unionSeats
      );
      expect(state.stateSenateSeats).toBe(
        representation.find((row) => row.id === state._id)?.republicSeats
      );
    }
  });
});
