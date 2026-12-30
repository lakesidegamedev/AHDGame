import type { Db } from "mongodb";
import { DEFAULT_LEGACY_COUNTRY_ID, type CountryId } from "@/lib/constants/countries";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { partyBudgetCollection } from "@/lib/db/repositories/partyBudget";
import { logger } from "@/lib/observability/logger";

/**
 * Check if a party has presence in a state.
 * Presence = at least 1 player character OR 1 elected official OR 1 active NPP.
 *
 * An NPP private citizen homed in the state counts, otherwise states with only
 * NPP members block Build Org for chairs and campaigners. Officials are checked
 * separately because an NPP can hold office outside its home state.
 *
 * @param db - Database connection
 * @param stateId - State to check
 * @param partyId - Party to check
 * @returns true if party has presence
 */
export async function checkPartyPresence(
  db: Db,
  stateId: string,
  partyId: string,
  countryId?: CountryId
): Promise<boolean> {
  const country = countryId
    ? countryId === DEFAULT_LEGACY_COUNTRY_ID
      ? {
          $or: [
            { countryId },
            { countryId: { $exists: false } },
            { countryId: { $type: "null" as const } },
          ],
        }
      : { countryId }
    : {};
  // Check for player characters
  const playerCount = await charactersCollection(db).countDocuments({
    party: partyId,
    homeState: stateId,
    ...country,
  });
  if (playerCount > 0) return true;

  // Check for elected officials (players and NPPs)
  const officialCount = await electedOfficialsCollection(db).countDocuments({
    party: partyId,
    state: stateId,
    ...country,
  });
  if (officialCount > 0) return true;

  // Check for active (non-retired) NPPs homed in the state for this party.
  const nppCount = await nppsCollection(db).countDocuments({
    party: partyId,
    homeState: stateId,
    retiredAt: null,
    ...country,
  });
  if (nppCount > 0) return true;

  return false;
}

/**
 * Update the presence flag for a state party and reset org budget if presence lost.
 *
 * @param db - Database connection
 * @param stateId - State to update
 * @param partyId - Party to update
 */
export async function updatePartyPresence(db: Db, stateId: string, partyId: string): Promise<void> {
  const key = `${stateId}_${partyId}`;
  const hasPresence = await checkPartyPresence(db, stateId, partyId);

  // Update presence flag
  await statePartyOrgCollection(db).updateOne(
    { _id: key },
    { $set: { hasPresence, updatedAt: new Date() } }
  );

  // If presence lost, reset org building budget to 0
  if (!hasPresence) {
    await partyBudgetCollection(db).updateOne(
      { partyId, scope: "state", stateId },
      { $set: { orgBuildingPercent: 0, updatedAt: new Date() } }
    );

    logger.info("Presence", `${partyId} lost presence in ${stateId}, org building reset to 0`);
  }
}
