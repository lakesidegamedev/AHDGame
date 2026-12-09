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
