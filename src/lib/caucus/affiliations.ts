import type { Db, ObjectId } from "mongodb";
import { caucusMembershipsCollection } from "@/lib/db/repositories/caucusMemberships";
import { caucusesCollection } from "@/lib/db/repositories/caucuses";
import type { CountryId } from "@/lib/constants/countriesCore";

export interface CaucusAffiliation {
  id: string;
  slug: string;
  name: string;
  color: string;
}
export interface CaucusSubject {
  id: ObjectId;
  memberType: "character" | "npp";
  factionId?: ObjectId | null;
}

/** Resolve only current membership rows backed by the subject's current caucus pointer. */
export async function loadCaucusAffiliations(
  db: Db,
  countryId: CountryId,
  partyId: string,
  subjects: CaucusSubject[]
): Promise<Map<string, CaucusAffiliation>> {
  const result = new Map<string, CaucusAffiliation>();
  const eligible = subjects.filter((subject) => subject.factionId);
  if (!eligible.length) return result;
  const memberships = await caucusMembershipsCollection(db)
    .find({
      countryId,
      partyId,
      status: "active",
      memberId: { $in: eligible.map((subject) => subject.id) },
    })
    .toArray();
  const subjectsByKey = new Map(
    eligible.map((subject) => [`${subject.memberType}:${subject.id}`, subject])
  );
  const valid = memberships.filter((membership) =>
    subjectsByKey
      .get(`${membership.memberType}:${membership.memberId}`)
      ?.factionId?.equals(membership.caucusId)
  );
  if (!valid.length) return result;
  const caucuses = await caucusesCollection(db)
    .find({
      _id: { $in: valid.map((membership) => membership.caucusId) },
      countryId,
      partyId,
      disbandedAt: null,
    })
    .toArray();
  const byId = new Map(caucuses.map((caucus) => [caucus._id.toString(), caucus]));
  for (const membership of valid) {
    const caucus = byId.get(membership.caucusId.toString());
    if (caucus)
      result.set(`${membership.memberType}:${membership.memberId}`, {
        id: caucus._id.toString(),
        slug: caucus.slug,
        name: caucus.name,
        color: caucus.color,
      });
  }
  return result;
}

/** The public profile must never load affiliation for a guest. */
export async function loadProfileCaucusAffiliation(
  db: Db,
  viewerAuthenticated: boolean,
  subject: { _id: ObjectId; countryId: CountryId; party: string; factionId?: ObjectId | null },
  partyExists: boolean,
  memberType: CaucusSubject["memberType"] = "character"
): Promise<CaucusAffiliation | null> {
  if (!viewerAuthenticated || !partyExists || !subject.party || !subject.factionId) return null;
  const affiliations = await loadCaucusAffiliations(db, subject.countryId, subject.party, [
    { id: subject._id, memberType, factionId: subject.factionId },
  ]);
  return affiliations.get(`${memberType}:${subject._id}`) ?? null;
}
