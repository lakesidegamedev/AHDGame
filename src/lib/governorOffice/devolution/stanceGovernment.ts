/**
 * The seated government whose incoming term carries a fresh stance allowance.
 * Only the UK resolves a Westminster ministry, so an incoming ministry inherits
 * the first stance change on each devolved region.
 */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { WestminsterGovernment } from "./rules";
import { loadWestminsterGovernment } from "./westminsterGovernment";

const MINISTRY_LOADERS: Partial<
  Record<CountryId, (db: Db) => Promise<WestminsterGovernment | null>>
> = {
  UK: loadWestminsterGovernment,
};

export function loadStanceGovernment(
  db: Db,
  countryId: CountryId
): Promise<WestminsterGovernment | null> {
  const load = MINISTRY_LOADERS[countryId];
  return load ? load(db) : Promise.resolve(null);
}
