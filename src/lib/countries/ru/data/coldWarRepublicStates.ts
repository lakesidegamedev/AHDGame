import type { State } from "@/lib/db/types";
import { buildAuthoredColdWarEconomicSnapshot } from "./coldWarAuthoredEconomicSnapshot";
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
