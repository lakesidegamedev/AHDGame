import { usesUKDevolution } from "@/lib/countries/uk/devolution/rules";
import { isUKRegionalExecutiveActive } from "@/lib/countries/uk/devolution/service";
import type { Db, ObjectId } from "mongodb";
import type { GovernorOfficeState } from "@/lib/db/types/governorOfficeState";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { getRegionalExecutiveOfficeKey, type CountryId } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";

/**
 * Returns the electedOfficials row for the regional chief executive of the
 * given (countryId, stateId), if and only if `characterId` is the holder.
 */
export async function getOfficeHolderRow(
  db: Db,
  countryId: CountryId,
  stateId: string,
  characterId: ObjectId
): Promise<ElectedOfficial | null> {
  if (
    usesUKDevolution(countryId) &&
    !(await isUKRegionalExecutiveActive(db, stateId.toUpperCase()))
  )
    return null;
  return electedOfficialsCollection(db).findOne({
    officeType: getRegionalExecutiveOfficeKey(countryId),
    state: stateId.toUpperCase(),
    characterId,
    countryId,
  });
}

/**
 * Returns the electedOfficials row for the regional chief executive of the
 * given (countryId, stateId), regardless of viewer. Used for "who is the
 * governor" lookups (e.g. seeding governorOfficeState).
 */
export async function getCurrentOfficeHolder(
  db: Db,
  countryId: CountryId,
  stateId: string
): Promise<ElectedOfficial | null> {
  if (
    usesUKDevolution(countryId) &&
    !(await isUKRegionalExecutiveActive(db, stateId.toUpperCase()))
  )
    return null;
  return electedOfficialsCollection(db).findOne({
    officeType: getRegionalExecutiveOfficeKey(countryId),
    state: stateId.toUpperCase(),
    countryId,
  });
}

/**
 * Returns the governorOfficeState row for (countryId, stateId), or null.
 */
export async function getOfficeState(
  db: Db,
  countryId: CountryId,
  stateId: string
): Promise<GovernorOfficeState | null> {
  return governorOfficeStateCollection(db).findOne({
    countryId,
    stateId,
  });
}
