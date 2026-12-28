import type { State } from "@/lib/db/types/state";
import { modernRegionalPopulation2027 } from "@/lib/seeds/reference/modernRegionalPopulation2027";
import { itRegions } from "./itRegions";

/**
 * Italy 2027 macro-regions reflecting the 2020 constitutional reform that
 * reduced the Chamber of Deputies from 630 to 400 seats and the Senate from
 * 315 to 200 elected seats. Base 1979/1991 eras keep `itRegions` (630/315).
 */
const DEPUTY_SEATS_2027: Readonly<Record<string, number>> = {
  IT_NW: 107,
  IT_NE: 74,
  IT_TUS: 41,
  IT_LAZ: 36,
  IT_CAM: 39,
  IT_SUD: 56,
  IT_SIC: 35,
  IT_SAR: 12,
};

const SENATE_SEATS_2027: Readonly<Record<string, number>> = {
  IT_NW: 53,
  IT_NE: 37,
  IT_TUS: 21,
  IT_LAZ: 18,
  IT_CAM: 20,
  IT_SUD: 29,
  IT_SIC: 16,
  IT_SAR: 6,
};

export const itRegions2027: State[] = modernRegionalPopulation2027("IT", itRegions).map(
  (region) => {
    const id = String(region._id);
    return {
      ...region,
      houseDistricts: DEPUTY_SEATS_2027[id] ?? region.houseDistricts,
      stateSenateSeats: SENATE_SEATS_2027[id] ?? region.stateSenateSeats,
    };
  }
);

export default itRegions2027;
