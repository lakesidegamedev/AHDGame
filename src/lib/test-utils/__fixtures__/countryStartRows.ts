import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { GLOBAL_STATE_COUNTRY_ID } from "@/lib/country/rules/countryTier";
import { COUNTRY_START_PARTS, type CountryStartPart } from "@/lib/world/eraReadiness";

/** What a started world actually contains for one country. Counts, never source files. */
export interface CountryStartRow extends Record<CountryStartPart, number> {
  joinable: boolean;
}

/** Parts every region needs its own document for. The rest need at least one. */
const PER_REGION: readonly CountryStartPart[] = [
  "voters",
  "regionProfiles",
  "economyStats",
  "politicalStats",
  "baselines",
];

/** The parts this country is missing, in report order. */
export function missingStartParts(row: CountryStartRow): CountryStartPart[] {
  return COUNTRY_START_PARTS.filter(
    (part) => row[part] < (PER_REGION.includes(part) ? Math.max(1, row.regions) : 1)
  );
}

/** Count one country's documents in a started world. */
export async function readCountryStartRow(db: Db, countryId: CountryId): Promise<CountryStartRow> {
  const regions = await db.collection("states").find({ countryId }).toArray();
  const ids = regions.map((region) => String(region._id));
  const byCountry = (name: string) => db.collection(name).countDocuments({ countryId });
  const byRegion = (name: string) =>
    db.collection<{ _id: string }>(name).countDocuments({ _id: { $in: ids } });
  const access = await db
    .collection<{ _id: string; enabledForPlayers?: boolean }>("countryGameStates")
    .findOne({ _id: countryId });
  return {
    regions: regions.length,
    parties: await byCountry("politicalParties"),
    partyBranches: await byCountry("statePartyOrg"),
    voters: await byCountry("stateDemographics"),
    regionProfiles: await byRegion("regionDemographics"),
    economyStats: await byRegion("macroMetrics"),
    politicalStats: await byCountry("politicalMetrics"),
    baselines: await byRegion("stateBaselines"),
    budget: await byCountry("federalBudget"),
    companies: await byCountry("corporations"),
    joinable: countryId === GLOBAL_STATE_COUNTRY_ID || access?.enabledForPlayers === true,
  };
}
