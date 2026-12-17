import type { ClientSession, Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { Election } from "@/lib/db/types/election";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import {
  listCountryOffices,
  resolveOfficeKeyForElectionType,
} from "@/lib/elections/officeResolution";

export function isNationalLegislativeElection(
  election: Pick<Election, "countryId" | "electionType">
): boolean {
  const countryId = election.countryId ?? "US";
  const key = resolveOfficeKeyForElectionType(countryId, election.electionType);
  return listCountryOffices(countryId).some(
    (office) =>
      office.key === key &&
      office.chamberSeats !== null &&
      !office.isExecutive &&
      !office.isSubNational
  );
}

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

/** An unseated mandate carries its electoral identity without conferring an office. */
export function declineLegislativeMandate(
  official: ElectedOfficial,
  candidateId: string
): ElectedOfficial {
  if (!official.party) return official;
  const seat = { ...official };
  delete seat.party;
  delete seat.seatsHeld;
  delete seat.nppId;
  delete seat.isNPP;
  delete seat.characterName;
  return {
    ...seat,
    characterId: null,
    legislativeAbstention: { partyId: official.party, candidateId, seats: official.seatsHeld ?? 1 },
  };
}
