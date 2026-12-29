/**
 * Converting a local-currency figure to US dollars for cross-country comparisons.
 * toUsd divides by a fixed base rate per country (for example GBP 0.75, JPY 106,
 * EUR 0.92); these are seed-time base rates, not the live exchange rate.
 */
/**
 * Static base exchange rates (local currency per 1 USD), seeded from
 * exchangeRates.baseRate. Used to normalize currency-valued state metrics to
 * USD for cross-country scoring and margins. Live rates fluctuate around
 * these; for threshold scoring the difference is negligible.
 */
const BASE_RATES_USD: Record<string, number> = {
  US: 1,
  UK: 0.75,
  JP: 106,
  DE: 0.92,
  CN: 7.2,
  BR: 5.0,
  IE: 0.92,
};

/** Modern starting rates (INITIAL_RATES_2027). Older worlds used other currencies. */
const MODERN_RATES_USD: Record<string, number> = {
  NG: 1478.97,
  FR: 0.92,
  IT: 0.92,
  ES: 0.92,
  GR: 0.92,
  AT: 0.92,
  FI: 0.92,
  SE: 10.568,
  TR: 32.806,
  RU: 92.5,
  UKR: 41.5,
  PL: 3.9812,
  HU: 353.2,
  RO: 4.5984,
  BG: 1.7993636,
  CA: 1.3698,
  QC: 1.3698,
  AB: 1.3698,
  SCO: 0.7824,
  WAL: 0.7824,
  RTX: 1,
  NEN: 1,
  RCA: 1,
  IN: 83.5,
  AU: 1.52,
  KR: 1380,
  TW: 32,
  SA: 3.75,
  IR: 42000,
  MX: 20,
  ZA: 18.52,
  AR: 1150,
};

const MODERN_RATES_FROM_YEAR = 1992;

/**
 * Planned economies that only exist in the older worlds. Their rates were set by
 * the state and moved between eras, so their figures stay in local currency.
 */
export const UNCONVERTED_COUNTRIES: ReadonlySet<string> = new Set(["DD", "CS", "YU", "BLR", "BAL"]);

/**
 * Convert a local-currency value to USD using base exchange rates.
 * Returns the value unchanged if the country has no rate for that year.
 * Without a year the value counts as modern.
 */
export function toUsd(localValue: number, countryId: string, year?: number | null): number {
  const modern = (year ?? MODERN_RATES_FROM_YEAR) >= MODERN_RATES_FROM_YEAR;
  const rate = BASE_RATES_USD[countryId] ?? (modern ? MODERN_RATES_USD[countryId] : undefined);
  if (!rate || rate === 1) return localValue;
  return localValue / rate;
}
