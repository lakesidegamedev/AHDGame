import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import type { Db, Filter } from "mongodb";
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

/**
 * Choose a single constituent election to finalize the shared platform, even
 * when primary resolution is partitioned into different election-id batches.
 */
export async function loadNationalManifestoLeads(
  db: Db,
  elections: readonly (CampaignElection & Pick<Election, "countryId">)[]
): Promise<Map<string, string>> {
  const boundaries = new Map<string, Filter<Election>>();
  for (const election of elections) {
    const { countryId, electionType, endTurn, endTime } = election;
    if (!usesNationalManifesto(countryId)) continue;
    const campaign = manifestoCampaignId(countryId, election);
    if (!campaign) continue;
    const boundary = Number.isSafeInteger(endTurn) ? { endTurn } : { endTime };
    boundaries.set(String(campaign), { countryId, electionType, ...boundary });
  }
  const leads = new Map<string, string>();
  if (boundaries.size === 0) return leads;

  const cohort = await electionsCollection(db)
    .find(
      { $or: [...boundaries.values()], status: { $ne: "cancelled" } },
      {
        projection: { _id: 1, countryId: 1, electionType: 1, endTurn: 1, endTime: 1 },
        sort: { _id: 1 },
      }
    )
    .toArray();
  for (const election of cohort) {
    const campaign = manifestoCampaignId(election.countryId, election);
    if (campaign && !leads.has(String(campaign))) {
      leads.set(String(campaign), String(election._id));
    }
  }
  return leads;
}
