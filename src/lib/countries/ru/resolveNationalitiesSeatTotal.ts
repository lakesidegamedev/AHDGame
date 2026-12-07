import type { Db } from "mongodb";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { nationalitiesSeatsForRegions } from "./data/ruSeats";

/** Additional republic capacity exists only in worlds seeded with that roster. */
export async function resolveNationalitiesSeatTotal(
  db: Db,
  regionId: string,
  preset?: string
): Promise<number | null> {
  if ((preset !== "1953-default" && preset !== "1979-default") || !regionId.startsWith("SU_"))
    return null;
  const country = await countryGameStatesCollection<{
    _id: string;
    ruColdWarRepublicRegions?: boolean;
  }>(db).findOne({ _id: "RU" }, { projection: { ruColdWarRepublicRegions: 1 } });
  return country?.ruColdWarRepublicRegions
    ? (nationalitiesSeatsForRegions([regionId], preset)[regionId] ?? null)
    : null;
}
