import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import {
  buildColdWarRepublicRepresentation,
  type ColdWarRepublicPreset,
} from "./coldWarRepublicPresets";

/** Use the existing Union single-list seat split for each republic delegation. */
export function buildColdWarRepublicHistoricalSeats(
  preset: ColdWarRepublicPreset
): HistoricalSeat[] {
  return buildColdWarRepublicRepresentation(preset).flatMap(
    ({ id, unionSeats, nationalitiesSeats }) =>
      (
        [
          ["supremeSovietDeputy", unionSeats],
          ["nationalitiesDeputy", nationalitiesSeats],
        ] as const
      ).flatMap(([officeType, seats]) => {
        const partySeats = Math.round(seats * 0.75);
        return [
          { state: id, officeType, party: "su_cpsu", seatsHeld: partySeats },
          { state: id, officeType, party: "independent", seatsHeld: seats - partySeats },
        ];
      })
  );
}
