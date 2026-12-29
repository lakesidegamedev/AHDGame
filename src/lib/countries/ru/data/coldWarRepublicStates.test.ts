import { describe, expect, it } from "vitest";
import { buildColdWarRepublicStates, buildColdWarUnionStates } from "./coldWarRepublicStates";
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
    const count = preset === "1953-default" ? 5 : 4;
    expect(states).toHaveLength(count);
    expect(new Set(states.map((row) => row._id)).size).toBe(count);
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
  it("keeps each source's reconciled GDP when building the Union roster", () => {
    const snapshot = buildAuthoredColdWarEconomicSnapshot(preset);
    const rows = buildColdWarUnionStates(preset);
    expect(rows).toHaveLength(preset === "1953-default" ? 19 : 18);
    for (const source of snapshot.regions) {
      expect(rows.find((row) => row._id === source.id)?.gdp).toBe(source.gdp);
    }
    expect(rows.reduce((sum, row) => sum + row.gdp, 0) * 1_000_000).toBeCloseTo(
      snapshot.nationalGdp,
      -2
    );
  });
});
