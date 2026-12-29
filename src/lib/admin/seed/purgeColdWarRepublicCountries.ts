import type { Db, Document } from "mongodb";
import {
  COLD_WAR_REPUBLIC_SOURCES,
  unionRepublicsIn,
} from "@/lib/countries/ru/data/coldWarRepublicAggregation";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { statesCollection } from "@/lib/db/repositories/states";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { demographicDefaultsCollection } from "@/lib/db/repositories/demographicDefaults";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { regionDemographicsCollection } from "@/lib/db/repositories/regionDemographics";
import { stateSectorSpecializationsCollection } from "@/lib/db/repositories/stateSectorSpecializations";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { congressionalDistrictsCollection } from "@/lib/db/repositories/congressionalDistricts";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";
import { stateMetricsCollection } from "@/lib/db/repositories/stateMetrics";
import { strategicSectorDesignationsCollection } from "@/lib/db/repositories/strategicSectorDesignations";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { partyBudgetCollection } from "@/lib/db/repositories/partyBudget";
import { partyChartersCollection } from "@/lib/db/repositories/partyCharters";

/** Remove reference rows for republics now represented by Union regions. */
export async function purgeColdWarRepublicCountries(db: Db, preset: string): Promise<void> {
  const members = unionRepublicsIn(preset);
  const countryIds = [...new Set(members.map((republic) => republic.countryId))];
  const regionIds = members.flatMap((republic) => [...republic.regions]);
  const aggregateIds = COLD_WAR_REPUBLIC_SOURCES.map((republic) => republic.id);
  const countryFilter = { countryId: { $in: countryIds } };
  await Promise.all([
    statesCollection<Document>(db).deleteMany(countryFilter),
    stateDemographicsCollection<Document>(db).deleteMany(countryFilter),
    demographicDefaultsCollection<Document>(db).deleteMany(countryFilter),
    statePartyOrgCollection<Document>(db).deleteMany(countryFilter),
    politicalMetricsCollection<Document>(db).deleteMany(countryFilter),
    macroMetricsCollection<Document>(db).deleteMany(countryFilter),
    federalBudgetCollection<Document>(db).deleteMany(countryFilter),
    stateBudgetsCollection<Document>(db).deleteMany(countryFilter),
    stateResourceCapacityCollection<Document>(db).deleteMany(countryFilter),
    congressionalDistrictsCollection<Document>(db).deleteMany(countryFilter),
    stateSectorSpecializationsCollection<Document>(db).deleteMany(countryFilter),
    stateDemographicTurnoutCollection<Document>(db).deleteMany(countryFilter),
    stateRegistrationPoolCollection<Document>(db).deleteMany(countryFilter),
    regionDemographicsCollection<Document>(db).deleteMany(countryFilter),
    stateMetricsCollection<Document>(db).deleteMany(countryFilter),
    strategicSectorDesignationsCollection<Document>(db).deleteMany(countryFilter),
    politicalPartiesCollection<Document>(db).deleteMany(countryFilter),
    partyBudgetCollection<Document>(db).deleteMany(countryFilter),
    partyChartersCollection<Document>(db).deleteMany(countryFilter),
    enactedLawsCollection<Document>(db).deleteMany(countryFilter),
  ]);
  const allIds = [...regionIds, ...aggregateIds];
  await Promise.all([
    macroMetricsCollection<{ _id: string }>(db).deleteMany({ _id: { $in: allIds } }),
    politicalMetricsCollection<{ _id: string }>(db).deleteMany({ _id: { $in: allIds } }),
    stateBaselinesCollection<{ _id: string }>(db).deleteMany({ _id: { $in: allIds } }),
    stateBudgetsCollection<{ _id: string }>(db).deleteMany({ _id: { $in: allIds } }),
    demographicDefaultsCollection<{ _id: string }>(db).deleteMany({ _id: { $in: allIds } }),
    statesCollection<{ _id: string }>(db).deleteMany({ _id: { $in: aggregateIds } }),
    stateDemographicsCollection<{ _id: string }>(db).deleteMany({ _id: { $in: aggregateIds } }),
    stateDemographicTurnoutCollection<{ _id: string }>(db).deleteMany({
      _id: { $in: aggregateIds },
    }),
    regionDemographicsCollection<{ _id: string }>(db).deleteMany({ _id: { $in: aggregateIds } }),
    statePartyOrgCollection<Document>(db).deleteMany({
      countryId: "RU",
      stateId: { $in: aggregateIds },
    }),
  ]);
}
