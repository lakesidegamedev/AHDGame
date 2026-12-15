import { buildDeRegionRows } from "./deRegionRows";

export const deRegions = buildDeRegionRows();

// Bundestag Wahlkreise per state for election spawning.
export const DE_WAHLKREISE_PER_LAND: Record<string, number> = Object.fromEntries(
  deRegions.map((r) => [r._id, r.houseDistricts])
);
