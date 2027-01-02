import type { HistoricalSeat } from "./historicalSeat";

type SeatsByRegion = Readonly<Record<string, Readonly<Partial<Record<string, number>>>>>;

/** A country's seated officials as plain data: national offices, and party seats per region. */
export interface OpeningRoster {
  national?: readonly HistoricalSeat[];
  byRegion: Readonly<Partial<Record<HistoricalSeat["officeType"], SeatsByRegion>>>;
}

/** One multi-seat roster row per office, region and party. */
export function expandOpeningRoster(roster: OpeningRoster): HistoricalSeat[] {
  const regional = Object.entries(roster.byRegion).flatMap(([officeType, regions]) =>
    Object.entries(regions ?? {}).flatMap(([state, partySeats]) =>
      Object.entries(partySeats).flatMap(([party, seatsHeld]) =>
        seatsHeld && seatsHeld > 0
          ? [{ state, officeType: officeType as HistoricalSeat["officeType"], party, seatsHeld }]
          : []
      )
    )
  );
  return [...(roster.national ?? []), ...regional];
}
