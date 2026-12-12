/**
 * Era-aware Laffer revenue cap shared by national budget accounting, omnibus
 * revenue projections, and the omnibus revenue panel.
 */

const REVENUE_CAP_KNEE = 0.4;
const REVENUE_CAP_COMPRESS = 0.4;
const COMMAND_ECONOMY_REVENUE_CAP_KNEE = 0.55;

/**
 * Per-country knee override for 1953 Stalinist command economies (BG/CS/HU/
 * PL/RO/YU, plus DD and the union republics; see `makeEasternBlocBudget1953`).
 * 55% keeps authored day-one defaults uncompressed while still guarding against
 * extreme future rates.
 */
const COMMAND_ECONOMY_REVENUE_CAP_COUNTRIES: ReadonlySet<string> = new Set([
  "BG",
  "CS",
  "DD",
  "HU",
  "PL",
  "RO",
  "YU",
  "UKR",
  "BLR",
  "BAL",
]);

function eraRevenueCapKnee(countryId?: string): number {
  return countryId && COMMAND_ECONOMY_REVENUE_CAP_COUNTRIES.has(countryId.toUpperCase())
    ? COMMAND_ECONOMY_REVENUE_CAP_KNEE
    : REVENUE_CAP_KNEE;
}

export function eraRevenueCapKneePercent(countryId?: string): number {
  return Math.round(eraRevenueCapKnee(countryId) * 100);
}

export function applyEraRevenueCap(
  rawTotal: number,
  gdp: number | undefined,
  eraYear: number | null,
  countryId?: string
): number {
  if (eraYear == null || !gdp || !Number.isFinite(gdp) || gdp <= 0) return rawTotal;
  const knee = eraRevenueCapKnee(countryId);
  const share = rawTotal / gdp;
  if (share <= knee) return rawTotal;
  return (knee + (share - knee) * REVENUE_CAP_COMPRESS) * gdp;
}
