/**
 * Parliamentary seat counts. countSeatsByParty totals seat holdings, and
 * getLargestParty and hasLostGoverningMajority read the resulting distribution.
 */
import type {
  GovernmentFormationStatus,
  GovernmentFormationType,
} from "@/lib/db/types/governmentFormation";

interface SeatHolding {
  party?: string | null;
  seatsHeld?: number | null;
}

interface CountrySeatHolding extends SeatHolding {
  countryId?: string | null;
  officeType: string;
}

function addPartySeats(seats: Record<string, number>, { party, seatsHeld }: SeatHolding): void {
  if (!party) return;
  seats[party] = (seats[party] ?? 0) + (seatsHeld ?? 1);
}

export function countSeatsByParty(holdings: readonly SeatHolding[]): Record<string, number> {
  const seats: Record<string, number> = {};
  for (const holding of holdings) addPartySeats(seats, holding);
  return seats;
}

export function countLowerChamberSeatsByCountry(
  holdings: readonly CountrySeatHolding[],
  lowerOfficeByCountry: ReadonlyMap<string, string>
): Record<string, Record<string, number>> {
  const seats: Record<string, Record<string, number>> = {};
  for (const countryId of lowerOfficeByCountry.keys()) seats[countryId] = {};

  for (const holding of holdings) {
    const { countryId, officeType } = holding;
    if (!countryId || lowerOfficeByCountry.get(countryId) !== officeType) continue;
    addPartySeats(seats[countryId], holding);
  }
  return seats;
}

/** Return the party's sequential ID as a string, or null when the distribution is empty. */
export function getLargestParty(seatsByParty: Record<string, number>): string | null {
  const entries = Object.entries(seatsByParty);
  if (entries.length === 0) return null;
  return entries.reduce((best, cur) => (cur[1] > best[1] ? cur : best))[0];
}

export function sumPartySeats(
  seatsByParty: Readonly<Record<string, number>>,
  partyIds: readonly string[]
): number {
  return partyIds.reduce((sum, partyId) => sum + (seatsByParty[partyId] ?? 0), 0);
}

export function countGoverningPartySeats(
  seatsByParty: Readonly<Record<string, number>>,
  leadingPartyId: string | null | undefined,
  coalitionPartyIds?: readonly string[] | null
): number {
  if (coalitionPartyIds?.length) return sumPartySeats(seatsByParty, coalitionPartyIds);
  return leadingPartyId ? (seatsByParty[leadingPartyId] ?? 0) : 0;
}

/** Minority governments and governments protected from collapse cannot lose majority status. */
export function hasLostGoverningMajority(input: {
  canCollapse: boolean;
  status: GovernmentFormationStatus;
  formationType: GovernmentFormationType | null;
  totalSeatsSupporting: number;
  majorityThreshold: number;
}): boolean {
  return (
    input.canCollapse &&
    input.status === "formed" &&
    (input.formationType === "majority" || input.formationType === "coalition") &&
    input.totalSeatsSupporting < input.majorityThreshold
  );
}
