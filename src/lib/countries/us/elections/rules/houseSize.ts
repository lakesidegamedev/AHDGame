export const US_HOUSE_TOTAL_SEATS = 435;
export const HOUSE_SIZE_LAW_ID = "us_house_apportionment_size";
export const CUBE_ROOT_HOUSE_SIZE_OPTION = 1;

export function houseSizeAtCensus(
  populations: Record<string, number>,
  useCubeRoot: boolean
): number {
  if (!useCubeRoot) return US_HOUSE_TOTAL_SEATS;
  const statePopulations = Object.values(populations);
  const total = statePopulations.reduce(
    (sum, population) => sum + (Number.isFinite(population) && population > 0 ? population : 0),
    0
  );
  if (total <= 0) return US_HOUSE_TOTAL_SEATS;
  return Math.max(statePopulations.length, Math.round(Math.cbrt(total)));
}
