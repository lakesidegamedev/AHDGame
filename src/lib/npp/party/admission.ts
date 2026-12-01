import type { Db, ObjectId } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { nppsCollection } from "@/lib/db/repositories/npps";

/** Call inside the same transaction as the party-related write. */
export async function claimNppPartyAdmission(
  db: Db,
  input: { nppId: ObjectId; countryId: CountryId; partyId: string; caucusId?: ObjectId }
): Promise<boolean> {
  const countryFilter =
    input.countryId === COUNTRY_CONFIGS.US.id
      ? { $or: [{ countryId: input.countryId }, { countryId: { $exists: false } }] }
      : { countryId: input.countryId };
  const factionFilter = input.caucusId
    ? { $or: [{ factionId: null }, { factionId: input.caucusId }] }
    : {};
  const claim = await nppsCollection(db).updateOne(
    {
      _id: input.nppId,
      party: input.partyId,
      retiredAt: null,
      $and: [countryFilter, factionFilter],
    },
    { $inc: { partyAdmissionRevision: 1 } }
  );
  return claim.matchedCount === 1;
}
