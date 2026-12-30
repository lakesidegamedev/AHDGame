/**
 * Country limit: a country stops taking new arrivals once it holds a large
 * share of the active players, and starts again when that share falls. Global
 * worlds only. Residents are never moved or removed.
 */
import { isRpMode, type RegionMode } from "@/lib/world/rp/rpModeManifest";

/** Below this many active players in the whole world, every country stays open. */
export const COUNTRY_LIMIT_MIN_ACTIVE_PLAYERS = 10;
/** A country at or above this percentage of active players closes. */
export const COUNTRY_LIMIT_CLOSE_PERCENT = 30;
/** A closed country opens again below this percentage, so it does not flicker. */
export const COUNTRY_LIMIT_REOPEN_PERCENT = 27;

/** One living character and the account that owns it. */
export interface CountryResident {
  userId: string;
  countryId: string;
}

export type CountryLimitReason =
  /** Under the limit. */
  | "open"
  /** At the limit, or not yet back under the reopening share. */
  | "full"
  /** This world has no country limit. */
  | "no-limit"
  /** Too few active players in the world for a share to mean anything. */
  | "few-players"
  /** Every country would be closed, so none is. */
  | "nowhere-else";

export interface CountryLimit {
  open: boolean;
  reason: CountryLimitReason;
  /** People with a living character here who count as active. */
  activePlayers: number;
  /** Share of all active players, rounded for display. */
  sharePercent: number;
}

export interface CountryLimitInput {
  regionMode: RegionMode | null | undefined;
  /** Countries players may join. */
  countryIds: readonly string[];
  /** Living player characters. A person with two profiles appears twice. */
  residents: readonly CountryResident[];
  /** Accounts that count as active under the shared activity rule. */
  activeUserIds: ReadonlySet<string>;
  /** Countries that were closed the last time this ran. */
  closedBefore: readonly string[];
}

/** Decide which countries take new arrivals. Counts people, not characters. */
export function resolveCountryLimits(input: CountryLimitInput): Record<string, CountryLimit> {
  const everyone = new Set<string>();
  const peopleByCountry = new Map<string, Set<string>>();
  for (const { userId, countryId } of input.residents) {
    if (!input.activeUserIds.has(userId)) continue;
    everyone.add(userId);
    const people = peopleByCountry.get(countryId) ?? new Set<string>();
    people.add(userId);
    peopleByCountry.set(countryId, people);
  }

  const total = everyone.size;
  const closedBefore = new Set(input.closedBefore);
  const standDown: CountryLimitReason | null = !isRpMode(input.regionMode)
    ? "no-limit"
    : total < COUNTRY_LIMIT_MIN_ACTIVE_PLAYERS
      ? "few-players"
      : null;

  const limits: Record<string, CountryLimit> = {};
  for (const countryId of input.countryIds) {
    const activePlayers = peopleByCountry.get(countryId)?.size ?? 0;
    const threshold = closedBefore.has(countryId)
      ? COUNTRY_LIMIT_REOPEN_PERCENT
      : COUNTRY_LIMIT_CLOSE_PERCENT;
    // Whole-number comparison: 3 of 10 must read as exactly 30%.
    const full = standDown === null && activePlayers * 100 >= total * threshold;
    limits[countryId] = {
      open: !full,
      reason: standDown ?? (full ? "full" : "open"),
      activePlayers,
      sharePercent: total === 0 ? 0 : Math.round((activePlayers * 100) / total),
    };
  }

  const all = Object.values(limits);
  if (all.length > 0 && all.every((limit) => !limit.open)) {
    for (const limit of all) {
      limit.open = true;
      limit.reason = "nowhere-else";
    }
  }
  return limits;
}

/** Closed country ids in a stable order. */
export function closedCountryIds(limits: Readonly<Record<string, CountryLimit>>): string[] {
  return Object.keys(limits)
    .filter((id) => !limits[id].open)
    .sort();
}

/** Open countries with the most offices no player holds, for "try one of these". */
export function suggestOpenCountries(
  limits: Readonly<Record<string, CountryLimit>>,
  openSeats: Readonly<Record<string, number>>,
  count = 3
): string[] {
  return Object.keys(limits)
    .filter((id) => limits[id].open)
    .sort(
      (a, b) =>
        (openSeats[b] ?? 0) - (openSeats[a] ?? 0) ||
        limits[a].activePlayers - limits[b].activePlayers ||
        a.localeCompare(b)
    )
    .slice(0, count);
}

/** "A", "A or B", "A, B or C". */
function nameList(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

/** The refusal a player reads when the country they picked is full. */
export function countryFullMessage(
  countryName: string,
  sharePercent: number,
  suggestedNames: readonly string[]
): string {
  const reason = `${countryName} is full for now. It holds ${sharePercent}% of active players, and places open again as players leave or go inactive.`;
  return suggestedNames.length > 0
    ? `${reason} Countries with room: ${nameList(suggestedNames)}.`
    : reason;
}
