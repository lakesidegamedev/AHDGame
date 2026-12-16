import { SCOTUS_1991_PRESET_DATA } from "./1991";
import { SCOTUS_2019_DEFAULT_SEED } from "./2019Default";
import type { ScotusPresetSeed } from "./types";

/**
 * Week-one benches, checked against the Court's judicial-oath and departure dates:
 * https://www.supremecourt.gov/about/members_text.aspx
 * Preserve the fictional names, leans and departure behavior already authored
 * in the adjacent game presets. Future occupants remain reference data: the
 * existing tenure system opens a vacancy instead of automatically seating them.
 *
 * Docket entries are year-granular, so same-year cases are excluded: otherwise
 * a decision made later in the opening year fires on the first turn. Later
 * cases use the already-authored docket and its existing year-based scheduling.
 */
function openingBench(source: ScotusPresetSeed, startYear: number): ScotusPresetSeed {
  const seats = source.seats.map((seat) => {
    const index = seat.historicalOccupants.findIndex(
      (occupant) =>
        occupant.seatedYear <= startYear &&
        (occupant.departureYear === null || occupant.departureYear > startYear)
    );
    if (index < 0)
      throw new Error(
        `Missing opening Supreme Court occupant for ${startYear}, seat ${seat.seatNumber}`
      );
    return { ...seat, historicalOccupants: seat.historicalOccupants.slice(index) };
  });
  return { seats, docket: source.docket.filter((entry) => entry.decisionYear > startYear) };
}

export const SCOTUS_1999_SEED = openingBench(SCOTUS_1991_PRESET_DATA, 1999);
export const SCOTUS_2007_SEED = openingBench(SCOTUS_1991_PRESET_DATA, 2007);
export const SCOTUS_2023_SEED = openingBench(SCOTUS_2019_DEFAULT_SEED, 2023);
