import type { ClientSession, Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

/** Read the parties once per resolution phase or within a native seating transaction. */
export async function loadLegislativeAbstention(
  db: Db,
  countryIds: readonly CountryId[],
  session?: ClientSession
): Promise<Map<CountryId, Set<string>>> {
  const byCountry = new Map(countryIds.map((id) => [id, new Set<string>()]));
  if (countryIds.length === 0) return byCountry;
  const parties = await politicalPartiesCollection(db)
    .find(
      {
        countryId: { $in: countryIds },
        legislativeAbstention: true,
        mergedIntoPartyId: { $exists: false },
      },
      { projection: { countryId: 1, sequentialId: 1 }, session }
    )
    .toArray();
  for (const party of parties) {
    byCountry.get(party.countryId)?.add(String(party.sequentialId));
  }
  return byCountry;
}
