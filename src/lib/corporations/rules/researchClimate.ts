/** Most a country's universities and science can add to its companies' research spending. */
export const RESEARCH_STANDING_MAX_BONUS = 0.2;
/** Extra research output at home for every frontier race the country has won. */
export const FRONTIER_WIN_RESEARCH_BONUS = 0.05;
const RESEARCH_CLIMATE_MAX = 1.3;

/**
 * How far a company's research money goes in its home country. Only ever a bonus:
 * weak public science adds nothing, it does not take away from private labs.
 */
export function researchClimateFactor(input: {
  /** Scientific research standing, 0 to 100. */
  standing: number | undefined;
  frontierWins: number;
}): number {
  const standing = Number.isFinite(input.standing)
    ? Math.max(0, Math.min(100, input.standing!)) / 100
    : 0;
  const factor =
    1 +
    RESEARCH_STANDING_MAX_BONUS * standing +
    FRONTIER_WIN_RESEARCH_BONUS * Math.max(0, input.frontierWins);
  return Math.round(Math.min(RESEARCH_CLIMATE_MAX, factor) * 1000) / 1000;
}

/** One factor per country from its regions' science scores and the races it has won. */
export function researchClimateByCountry(
  regions: Iterable<{ countryId: string; standing: number | undefined }>,
  raceWinnerKeys: Iterable<string | undefined>
): Map<string, number> {
  const totals = new Map<string, { sum: number; regions: number }>();
  for (const { countryId, standing } of regions) {
    if (!Number.isFinite(standing)) continue;
    const row = totals.get(countryId) ?? { sum: 0, regions: 0 };
    row.sum += standing!;
    row.regions += 1;
    totals.set(countryId, row);
  }
  const wins = new Map<string, number>();
  for (const key of raceWinnerKeys) {
    if (!key?.startsWith("country:")) continue;
    const countryId = key.slice("country:".length);
    wins.set(countryId, (wins.get(countryId) ?? 0) + 1);
  }
  return new Map(
    [...new Set([...totals.keys(), ...wins.keys()])].map((countryId) => {
      const row = totals.get(countryId);
      return [
        countryId,
        researchClimateFactor({
          standing: row ? row.sum / row.regions : undefined,
          frontierWins: wins.get(countryId) ?? 0,
        }),
      ];
    })
  );
}
