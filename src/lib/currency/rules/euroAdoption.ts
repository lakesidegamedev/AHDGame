import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
/**
 * Euro adoption conversion rules (portable rules core).
 *
 * Pure data in, plain data out: no database, wall clock, randomness,
 * environment, network, or app-layer imports. The shells (seeders, turn
 * phases) load documents, call these helpers, and write results back.
 *
 * RATE BASIS. Conversions use the game's authored rate tables. A legacy
 * amount converts to euros at the cross rate implied by the same table the seeder seeds from, so the
 * anchor (internal-unit) value is conserved exactly:
 *
 *   EUR = legacy x R_EUR(anchor) / R_legacy
 *
 * where both rates are local-currency-per-anchor from one table. Official
 * parities would shrink France ~30% in anchor terms: a smuggled balance
 * change. Ireland's factor is exactly 1.0 (amounts unchanged, code flips).
 * Bulgaria's 2027 BGN row is explicitly pinned to its ECB parity, so its
 * BGN-to-EUR factor is exactly 1 / 1.95583.
 *
 * PRESET GATING. Only the 2027-default preset starts with the euro adopted.
 * Every helper takes the preset id explicitly and passes non-euro presets
 * through untouched, so 1991 (and every other pre-euro world) behaves
 * byte-identically to before.
 */

export type EuroMemberCountryId = "DE" | "FR" | "IT" | "ES" | "GR" | "AT" | "FI" | "IE" | "BG";

/** ECB irrevocable Bulgarian lev per euro rate, effective 1 January 2026.
 * https://www.ecb.europa.eu/press/pr/date/2026/html/ecb.pr260101~c830245e42.en.html */
export const BGN_PER_EUR = 1.95583;

/** Countries euroized immediately after a fresh 2027 bootstrap. Bulgaria joined
 * on 1 January 2026 at BGN 1.95583 per EUR.
 * https://www.ecb.europa.eu/press/pr/date/2026/html/ecb.pr260101~c830245e42.en.html */
export const EUROZONE_2027_MEMBERS: readonly EuroMemberCountryId[] = [
  "DE",
  "FR",
  "IT",
  "ES",
  "GR",
  "AT",
  "FI",
  "IE",
  "BG",
];

/**
 * Historical euro adoption year per member. GR joined in 2001, BG in 2026,
 * and the original seven here in 1999. Era-aware readers use this to decide
 * whether a world of a given starting year starts adopted.
 */
/** Members whose adoption year is 1999 (GR joined in 2001). */
const EURO_1999_ADOPTERS: ReadonlySet<string> = new Set(
  EUROZONE_2027_MEMBERS.filter(
    (member) => !countryHasFeature("grLib", member) && !countryHasFeature("bgLib", member)
  )
);

export function euroAdoptionYear(countryId: string): number | null {
  if (countryHasFeature("grLib", countryId)) return 2001;
  if (countryHasFeature("bgLib", countryId)) return 2026;
  if (EURO_1999_ADOPTERS.has(countryId)) return 1999;
  return null;
}

/** Presets whose fresh bootstrap starts with the euro adopted. */
const EURO_PRESETS: ReadonlySet<string> = new Set(["2007-default", "2019-default", "2027-default"]);

/** True when a fresh world of `preset` starts with `countryId` on the euro. */
export function isEuroAdopted(countryId: string, preset: string): boolean {
  if (!EURO_PRESETS.has(preset)) return false;
  if (!(EUROZONE_2027_MEMBERS as readonly string[]).includes(countryId)) return false;
  if (preset === "2007-default") {
    const adopted = euroAdoptionYear(countryId);
    return adopted !== null && adopted <= 2007;
  }
  if (preset === "2019-default") {
    const adopted = euroAdoptionYear(countryId);
    return adopted !== null && adopted <= 2019;
  }
  return true;
}

/**
 * Multiplicative legacy-to-euro factor from one authored rate table:
 * `R_EUR(anchor) / R_legacy`, both local-currency-per-anchor. Multiplying a
 * legacy amount by it conserves anchor value exactly (up to float rounding).
 * Returns 1 when either rate is missing or non-positive, so unknown inputs
 * pass through instead of zeroing balances.
 */
export function euroConversionFactor(legacyRate: number, eurAnchorRate: number): number {
  if (
    !Number.isFinite(legacyRate) ||
    !Number.isFinite(eurAnchorRate) ||
    legacyRate <= 0 ||
    eurAnchorRate <= 0
  ) {
    return 1;
  }
  return eurAnchorRate / legacyRate;
}

/**
 * Convert a legacy-currency amount to euros at the authored cross rate.
 * Non-finite amounts pass through; the factor guard above handles bad rates.
 */
export function convertLegacyToEuro(
  legacyAmount: number,
  legacyRate: number,
  eurAnchorRate: number
): number {
  if (!Number.isFinite(legacyAmount)) return legacyAmount;
  return legacyAmount * euroConversionFactor(legacyRate, eurAnchorRate);
}

/**
 * Anchor value of a legacy amount: what the shared internal unit sees.
 * Converting legacy -> euro at the cross rate preserves this exactly, which
 * is the property the conformance tests assert (budget/FX agreement).
 */
export function legacyAnchorValue(legacyAmount: number, legacyRate: number): number {
  if (!Number.isFinite(legacyAmount) || !Number.isFinite(legacyRate) || legacyRate <= 0) {
    return NaN;
  }
  return legacyAmount / legacyRate;
}
