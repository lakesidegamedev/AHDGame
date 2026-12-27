import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

/**
 * Hryvnia transition rules (portable rules core).
 *
 * Pure data in, plain data out: no database, wall clock, randomness,
 * environment, network, or app-layer imports.
 *
 * RATE BASIS. Ukraine's 2027 USD/UAH anchor is an explicit continuity
 * calibration (41.5 UAH per USD), not a published 2027 observation. Inverting
 * gives 1 / 41.5 ≈ 0.024096385542168676 USD per UAH for `UKR_2027`.
 *
 * PRESET GATING. Only `2027-default` starts Ukraine on the modern hryvnia
 * (UAH). Cold-War presets (`1953-default`, `1979-default`) keep the Soviet
 * ruble (SUR) byte-identically.
 */
export const UKR_2027_UAH_PER_USD = 41.5;

export const UKR_2027_USD_PER_UAH = 1 / UKR_2027_UAH_PER_USD;

const UAH_PRESETS: ReadonlySet<string> = new Set(["2027-default"]);

/** True when a fresh world of `preset` starts `countryId` on the hryvnia. */
export function isHryvniaAdopted(countryId: string, preset: string): boolean {
  if (!UAH_PRESETS.has(preset)) return false;
  return countryHasFeature("ukrLib", countryId);
}
