import type { Election } from "@/lib/db/types/election";
import type { ElectedOfficial } from "@/lib/db/types/officials";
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
