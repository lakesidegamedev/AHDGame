import type { HistoricalSeat } from "./historicalSeat";

/** One multi-seat roster row per region and party from a region by party seat table. */
export function expandRegionSeats(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<string, number>>>>>,
  officeType: HistoricalSeat["officeType"]
): HistoricalSeat[] {
  return Object.entries(byRegion).flatMap(([state, partySeats]) =>
    Object.entries(partySeats).flatMap(([party, seatsHeld]) =>
      seatsHeld && seatsHeld > 0 ? [{ state, officeType, party, seatsHeld }] : []
    )
  );
}
