import type { State } from "@/lib/db/types/state";
import { buildAuthoredColdWarEconomicSnapshot } from "./coldWarAuthoredEconomicSnapshot";
import { ruRegions1953 } from "./ruRegions1953";
import { ruRegions } from "./ruRegions";
import {
  buildColdWarRepublicPreset,
  buildColdWarRepublicRepresentation,
  type ColdWarRepublicPreset,
} from "./coldWarRepublicPresets";

/** Prepare the five republic rows in the same currency and GDP basis as the Union. */
export function buildColdWarRepublicStates(preset: ColdWarRepublicPreset): State[] {
  const aggregates = buildColdWarRepublicPreset(preset);
  const representation = new Map(
    buildColdWarRepublicRepresentation(preset).map((row) => [row.id, row])
  );
  const economics = new Map(
    buildAuthoredColdWarEconomicSnapshot(preset).regions.map((row) => [row.id, row])
  );
  return aggregates.map((row) => {
    const seats = representation.get(row.id);
    const economy = economics.get(row.id);
    if (!seats || !economy) throw new Error(`Missing republic seed inputs: ${row.id}`);
    return {
      _id: row.id,
      countryId: "RU",
      regionType: "state",
      name: row.name,
      population: row.population,
      gdp: economy.gdp,
      houseDistricts: seats.unionSeats,
      stateSenateSeats: seats.republicSeats,
      region: "Soviet Union",
      votingSystem: "fptp",
    };
  });
}

/** Prepare the complete Union roster with each source reconciled before merging. */
export function buildColdWarUnionStates(preset: ColdWarRepublicPreset): State[] {
  const economic = new Map(
    buildAuthoredColdWarEconomicSnapshot(preset).regions.map((row) => [row.id, row.gdp])
  );
  const existing = preset === "1953-default" ? ruRegions1953 : ruRegions;
  return [
    ...existing.map((state) => {
      const gdp = economic.get(state._id);
      if (gdp == null) throw new Error(`Missing Union region GDP: ${state._id}`);
      return { ...state, gdp };
    }),
    ...buildColdWarRepublicStates(preset),
  ];
}
