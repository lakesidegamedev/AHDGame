import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

/**
 * Hryvnia transition rules (portable rules core; 2027-default uses UAH at
 * 41.5/USD while Cold-War presets keep SUR byte-identically).
 */
export const UKR_2027_UAH_PER_USD = 41.5;

export const UKR_2027_USD_PER_UAH = 1 / UKR_2027_UAH_PER_USD;

const UAH_PRESETS: ReadonlySet<string> = new Set(["2027-default"]);

/** True when a fresh world of `preset` starts `countryId` on the hryvnia. */
export function isHryvniaAdopted(countryId: string, preset: string): boolean {
  if (!UAH_PRESETS.has(preset)) return false;
  return countryHasFeature("ukrLib", countryId);
}
