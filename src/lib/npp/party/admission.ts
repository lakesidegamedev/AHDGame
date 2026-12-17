import type { Db, ObjectId } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { caucusMembershipsCollection } from "@/lib/db/repositories/caucusMemberships";
import { slateCandidatesCollection } from "@/lib/db/repositories/slateCandidates";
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

/** Release associations tied to the party an NPP has just left. */
export async function clearNppPartyAssociations(db: Db, ids: ObjectId[], now: Date) {
  await caucusMembershipsCollection(db).updateMany(
    { memberType: "npp", memberId: { $in: ids }, status: { $in: ["active", "invited"] } },
    { $set: { status: "left", leftAt: now, updatedAt: now } }
  );
  await slateCandidatesCollection(db).updateMany(
    {
      candidateType: "npp",
      candidateId: { $in: ids },
      status: { $in: ["invited", "considering"] },
    },
    { $set: { status: "withdrawn", refusalReason: "npp_unavailable", updatedAt: now } }
  );
}
