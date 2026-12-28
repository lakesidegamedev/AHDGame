/**
 * How the turn engine runs each country.
 *
 * - `player`: registered and open to players. The US is here unless a row
 *   closes it: it runs off the global game state, so an open US has no row.
 * - `npp`: registered, run by the full simulation, not open to players.
 * - `background`: registered (country document, currency, exchange rate) but
 *   outside the full simulation. Every per-country turn phase skips it.
 * - `absent`: not registered in this world (era-absent, dissolved, or never
 *   activated).
 */
export type CountryTier = "player" | "npp" | "background" | "absent";

/** The fields of a `countryGameStates` row the tier depends on. */
export interface CountryTierRow {
  _id: string;
  enabledForPlayers?: boolean;
  backgroundCountry?: boolean;
}

/** The country that runs off the global game state and has no tier row while open to players. */
export const GLOBAL_STATE_COUNTRY_ID = "US";

/**
 * Tier of one country. `registered` is the registry's answer, so era absence,
 * dissolution and activation keep exactly one definition.
 *
 * Background wins over `enabledForPlayers`: a country without seeded regions,
 * corporations or politicians cannot be opened by an access toggle alone.
 */
export function resolveCountryTier(
  countryId: string,
  registered: boolean,
  row: CountryTierRow | undefined
): CountryTier {
  if (!registered) return "absent";
  if (row?.backgroundCountry === true) return "background";
  const openWithoutRow = countryId === GLOBAL_STATE_COUNTRY_ID;
  if (row?.enabledForPlayers ?? openWithoutRow) return "player";
  return "npp";
}

/** True for the tiers the full simulation runs. */
export function isFullSimulationTier(tier: CountryTier): boolean {
  return tier === "player" || tier === "npp";
}
