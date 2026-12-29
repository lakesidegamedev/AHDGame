import { RP_ACTIVE_COUNTRIES, type RpActiveCountryId } from "@/lib/world/rp/rpModeManifest";
import { isShippingPreset, type ShippingPreset } from "@/lib/world/eraRoster";
import report from "@/lib/world/eraStartReport.json";

/**
 * The countries every era must contain in full. The same list in every starting
 * year and in both Global and Classic mode.
 */
export const CORE_COUNTRIES = RP_ACTIVE_COUNTRIES;
export type CoreCountryId = RpActiveCountryId;

/** Parts a started world must contain for a core country to count as ready. */
export const COUNTRY_START_PARTS = [
  "regions",
  "parties",
  "partyBranches",
  "voters",
  "regionProfiles",
  "economyStats",
  "politicalStats",
  "baselines",
  "budget",
  "companies",
  "politicians",
  "elections",
  "centralBank",
] as const;
export type CountryStartPart = (typeof COUNTRY_START_PARTS)[number];

export type CountryStartStatus = "ready" | "partly built" | "not built";

export interface EraStartEntry {
  /** False when the era fails before a world exists. */
  starts: boolean;
  /** Text the failure must contain. Present only when the era does not start. */
  error?: string;
  countries: Partial<Record<CoreCountryId, { missing: CountryStartPart[] }>>;
}

/**
 * What each era contained the last time it was started for real.
 *
 * The preset bootstrap tests start every era and compare it with this file, so
 * it cannot claim more than a started world holds.
 */
export const ERA_START_REPORT = report as Record<ShippingPreset, EraStartEntry>;

export function countryStartStatus(missing: readonly CountryStartPart[]): CountryStartStatus {
  if (missing.length === 0) return "ready";
  return missing.length === COUNTRY_START_PARTS.length ? "not built" : "partly built";
}

export interface EraReadiness {
  ready: boolean;
  /** Core countries that hold every part. */
  readyCountries: number;
  /** One plain sentence. Null when the era is ready. */
  reason: string | null;
}

/** The era whose world data a start preset uses. Null for a start with no era world. */
function eraOf(presetId: string): ShippingPreset | null {
  if (isShippingPreset(presetId)) return presetId;
  return presetId === "2019-no-parties" ? "2019-default" : null;
}

/** Whether a start preset opens a finished world, and if not, why. */
export function eraReadiness(
  presetId: string,
  entries: Record<ShippingPreset, EraStartEntry> = ERA_START_REPORT
): EraReadiness {
  const era = eraOf(presetId);
  if (!era) return { ready: true, readyCountries: 0, reason: null };
  const entry = entries[era];
  const total = CORE_COUNTRIES.length;
  if (!entry.starts) {
    return {
      ready: false,
      readyCountries: 0,
      reason: "This era does not start yet. Some of its data is missing.",
    };
  }
  const readyCountries = CORE_COUNTRIES.filter(
    (id) => entry.countries[id]?.missing.length === 0
  ).length;
  if (readyCountries === total) return { ready: true, readyCountries, reason: null };
  return {
    ready: false,
    readyCountries,
    reason: `${readyCountries} of ${total} core countries are finished in this era.`,
  };
}
