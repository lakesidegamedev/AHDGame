/** Database side of the country limit. The rule itself is in rules/countryLimit.ts. */
import type { Db, ObjectId } from "mongodb";
import { getCountryDisplayName, type CountryId } from "@/lib/constants/countries";
import { getEnabledCountryIdsFromDb } from "@/lib/countryAccess";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { boundSession } from "@/lib/db/sessionDb";
import { isRpMode } from "@/lib/world/rp/rpModeManifest";
import { activeUserIds } from "./playerActivity";
import {
  closedCountryIds,
  countryFullMessage,
  resolveCountryLimits,
  suggestOpenCountries,
  type CountryLimit,
} from "./rules/countryLimit";

export const COUNTRY_FULL_CODE = "COUNTRY_FULL";

export interface CountryLimitStatus {
  limits: Record<string, CountryLimit>;
  /** Closed country ids. */
  closed: string[];
  /** Open countries to offer instead. Empty while nothing is closed. */
  suggested: string[];
}

export interface CountryFullRefusal {
  message: string;
  suggestedCountryIds: string[];
}

/** Current state of the limit, or null when this world has none. Read only. */
export async function loadCountryLimitStatus(
  db: Db,
  now: Date
): Promise<(CountryLimitStatus & { preset: string | undefined }) | null> {
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { regionMode: 1, countryLimit: 1, preset: 1 } }
  );
  if (!isRpMode(state?.regionMode)) return null;

  const countryIds = await getEnabledCountryIdsFromDb(db);
  const characters = await charactersCollection(db)
    .find({ retiredAt: { $exists: false } })
    .project<{ userId?: ObjectId; countryId?: string }>({ userId: 1, countryId: 1 })
    .toArray();
  const owners = new Map<string, ObjectId>();
  const residents = characters.flatMap(({ userId, countryId }) => {
    if (!userId || !countryId) return [];
    owners.set(userId.toString(), userId);
    return [{ userId: userId.toString(), countryId }];
  });

  const limits = resolveCountryLimits({
    regionMode: state.regionMode,
    countryIds,
    residents,
    activeUserIds: await activeUserIds(db, [...owners.values()], now),
    closedBefore: state.countryLimit?.closed ?? [],
  });
  const closed = closedCountryIds(limits);
  return {
    limits,
    closed,
    suggested: closed.length > 0 ? suggestOpenCountries(limits, await loadOpenSeats(db)) : [],
    preset: state.preset,
  };
}

/** Elected offices per country that no player holds. */
async function loadOpenSeats(db: Db): Promise<Record<string, number>> {
  const officials = await electedOfficialsCollection(db)
    .find({ characterId: null })
    .project<{ countryId?: string; seatsHeld?: number }>({ countryId: 1, seatsHeld: 1 })
    .toArray();
  const seats: Record<string, number> = {};
  for (const { countryId, seatsHeld } of officials) {
    if (countryId) seats[countryId] = (seats[countryId] ?? 0) + (seatsHeld ?? 1);
  }
  return seats;
}

/**
 * Ask for a place in a country, just before the arrival is saved. Returns a
 * refusal when the country is full, or null when the arrival may go ahead.
 *
 * Must join the arrival's transaction. Every claim writes the same game state
 * record, so two arrivals at once conflict and the later one counts again with
 * the first already settled.
 */
export async function claimCountryPlace(
  db: Db,
  countryId: CountryId,
  now: Date
): Promise<CountryFullRefusal | null> {
  const status = await loadCountryLimitStatus(db, now);
  if (!status) return null;
  if (!boundSession(db)) throw new Error("Claiming a country place requires a transaction");
  await gameStateCollection(db).updateOne(
    { _id: "current" },
    { $set: { "countryLimit.closed": status.closed }, $inc: { "countryLimit.revision": 1 } }
  );
  const limit = status.limits[countryId];
  if (!limit || limit.open) return null;
  const nameOf = (id: string) => getCountryDisplayName(id as CountryId, status.preset);
  return {
    message: countryFullMessage(
      nameOf(countryId),
      limit.sharePercent,
      status.suggested.map((id) => nameOf(id))
    ),
    suggestedCountryIds: status.suggested,
  };
}

/** Hourly: remember which countries are closed, so the reopening share holds between arrivals. */
export async function refreshCountryLimit(db: Db, now: Date): Promise<void> {
  const status = await loadCountryLimitStatus(db, now);
  if (!status) return;
  await gameStateCollection(db).updateOne(
    { _id: "current" },
    { $set: { "countryLimit.closed": status.closed } }
  );
}
