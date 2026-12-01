import type { Db } from "mongodb";
import { ABSENT_COUNTRY_REGION_COLLECTIONS } from "./purgeAbsentCountryRegions";
import { COLD_WAR_REPUBLIC_SOURCES } from "@/lib/countries/ru/data/coldWarRepublicAggregation";

/** Remove reference rows for republics now represented by Union regions. */
export async function purgeColdWarRepublicCountries(db: Db): Promise<void> {
  const countryIds = ["UKR", "BLR", "BAL"];
  const regionIds = COLD_WAR_REPUBLIC_SOURCES.flatMap((republic) => [...republic.regions]);
  const aggregateIds = COLD_WAR_REPUBLIC_SOURCES.map((republic) => republic.id);
  for (const name of [...ABSENT_COUNTRY_REGION_COLLECTIONS, "enactedLaws"]) {
    await db.collection(name).deleteMany({ countryId: { $in: countryIds } });
  }
  for (const name of [
    "macroMetrics",
    "politicalMetrics",
    "stateBaselines",
    "stateBudgets",
    "demographicDefaults",
  ]) {
    await db.collection<{ _id: string }>(name).deleteMany({ _id: { $in: regionIds } });
  }
  for (const name of [
    "states",
    "macroMetrics",
    "politicalMetrics",
    "stateBaselines",
    "stateBudgets",
    "stateDemographics",
    "demographicDefaults",
    "stateDemographicTurnout",
    "regionDemographics",
  ]) {
    await db.collection<{ _id: string }>(name).deleteMany({ _id: { $in: aggregateIds } });
  }
  await db
    .collection("statePartyOrg")
    .deleteMany({ countryId: "RU", stateId: { $in: aggregateIds } });
}
