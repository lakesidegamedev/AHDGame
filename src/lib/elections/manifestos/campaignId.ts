import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { Election } from "@/lib/db/types/election";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { hasManifestoCampaign, nationalManifestoKey, usesNationalManifesto } from "./campaigns";

type CampaignElection = Pick<Election, "_id" | "electionType" | "endTurn" | "endTime">;

/** Related regional contests share a campaign without depending on which region was seeded first. */
export function manifestoCampaignId(
  countryId: CountryId,
  election: CampaignElection
): ObjectId | null {
  if (!hasManifestoCampaign(countryId, election.electionType)) return null;
  if (!usesNationalManifesto(countryId)) return election._id;
  const key = nationalManifestoKey(countryId, election);
  return key ? new ObjectId(createHash("sha256").update(key).digest("hex").slice(0, 24)) : null;
}

/** Only one regional primary finalizes the shared national manifesto. */
export async function isManifestoCampaignLead(
  db: Db,
  countryId: CountryId,
  election: CampaignElection
): Promise<boolean> {
  if (!usesNationalManifesto(countryId)) return true;
  const boundary = Number.isSafeInteger(election.endTurn)
    ? { endTurn: election.endTurn }
    : { endTime: election.endTime };
  const lead = await electionsCollection(db).findOne(
    { countryId, electionType: election.electionType, ...boundary, status: { $ne: "cancelled" } },
    { projection: { _id: 1 }, sort: { _id: 1 } }
  );
  return lead?._id.equals(election._id) === true;
}
