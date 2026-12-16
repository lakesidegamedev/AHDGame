import { FEDERAL_RESERVE_COUNTRY } from "@/lib/constants/federalReserve";

export function isFedChairCountry(countryId: string): boolean {
  return countryId === FEDERAL_RESERVE_COUNTRY;
}

/** A chair nomination is tied to the chair seat, including an empty seat. */
export function isFedChairNomination(input: {
  countryId: string;
  seatIsChair: boolean;
  makeChair?: boolean;
}): boolean {
  return isFedChairCountry(input.countryId) && (input.seatIsChair || input.makeChair === true);
}

/** A nomination cannot displace a different chair after its filing. */
export function sameChairAppointment(
  expected: { seatId: string; occupantId: string | null; appointedAtTurn: number | null },
  actual: { seatId: string; occupantId: string | null; appointedAtTurn: number | null }
): boolean {
  return (
    expected.seatId === actual.seatId &&
    expected.occupantId === actual.occupantId &&
    expected.appointedAtTurn === actual.appointedAtTurn
  );
}

/**
 * Confirm whether the chair seat still matches the nomination's pinned
 * incumbent, or vacated cleanly after a pre-expiry renewal was filed. Rejects
 * any nomination if a different occupant stepped into the seat in the meantime.
 */
export function chairSeatEligibleForConfirmedNomination(
  expected: { seatId: string; occupantId: string | null; appointedAtTurn: number | null },
  actual: { seatId: string; occupantId: string | null; appointedAtTurn: number | null }
): boolean {
  if (sameChairAppointment(expected, actual)) return true;
  return (
    expected.seatId === actual.seatId && expected.occupantId !== null && actual.occupantId === null
  );
}
