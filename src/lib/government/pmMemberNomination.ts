import { type Db, type ObjectId } from "mongodb";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

/** A live lower-house seat, not a stored character office, grants this route. */
export async function pmMemberNominationSeat(
  db: Db,
  countryId: string,
  characterId: ObjectId,
  lowerOfficeType: string
) {
  if (!countryHasFeature("pmNominationByLowerMember", countryId)) return null;
  return electedOfficialsCollection(db).findOne(
    { countryId, characterId, officeType: lowerOfficeType, isNPP: { $ne: true } },
    { projection: { _id: 1, characterId: 1, officeType: 1, countryId: 1, party: 1 } }
  );
}
