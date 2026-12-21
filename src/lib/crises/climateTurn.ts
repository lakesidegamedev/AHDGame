import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { spendingProvider } from "@/lib/metricEngine/spendingProvider";
import { loadActiveAgencyNudgesByCountry } from "@/lib/internationalOrganizations/agency";
import {
  advanceClimateExposure,
  climateProfileForStartingYear,
  effectiveEmissions,
  populationWeightedEmissions,
} from "./rules/climateFeedback";
import { loadTransitionPolicies, summarisePowerFleet } from "@/lib/energyTransition/policies";
import { NO_TRANSITION_POLICY, policyEmissionsCut } from "@/lib/energyTransition/rules";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateMetricsCollection } from "@/lib/db/repositories/stateMetrics";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { climateFeedbackStateCollection } from "@/lib/db/repositories/climateFeedbackState";
import { legacyValueFromPoliticalScore } from "@/lib/politicalMetrics/derive/legacyInversion";

export interface ClimateFeedbackState {
  _id: "world";
  pressure: number;
  globalTonsPerCapita: number;
  lastMeasuredTurn: number;
}

interface PopulationRow {
  _id: string;
  countryId?: CountryId;
  population?: number;
  regionType?: string;
}

interface EmissionsRow {
  _id: string;
  environment?: { carbonEmissions?: { value?: number } };
}

interface PoliticalEnvRow {
  _id: string;
  values?: Record<string, number>;
}

interface PowerSectorRow {
  sectorType: string;
  strategyId?: string | null;
  stateId: string;
  countryId?: string | null;
  capitalStock?: number;
  revenue?: number;
}

/** Adjust regional tCO2/capita using live national clean-power generation share when sectors exist. */
function fleetEmissionsMultiplier(cleanShare: number | undefined): number {
  if (typeof cleanShare !== "number" || !Number.isFinite(cleanShare)) return 1;
  return Math.max(0.55, Math.min(1.35, 1 + (0.4 - cleanShare) * 0.75));
}

/** One global atmosphere; live mitigation effort changes the annual sample for everyone. */
export async function processClimateFeedbackTurn(
  db: Db,
  turn: number,
  opts?: { startingYear?: number }
): Promise<number> {
  const profile = climateProfileForStartingYear(opts?.startingYear);
  const collection = climateFeedbackStateCollection<ClimateFeedbackState>(db);
  const prior = await collection.findOne({ _id: "world" });
  // A world that opts in opens on its seeded pressure until the first sample.
  const oldPressure = prior?.pressure ?? profile.startingPressure;
  if (turn % TURNS_PER_YEAR !== 0 || (prior && prior.lastMeasuredTurn >= turn)) return oldPressure;

  const [regions, metrics, politicalDocs, powerSectors, spending, agencies, transitionPolicies] =
    await Promise.all([
      statesCollection<PopulationRow>(db)
        .find(
          { regionType: { $nin: ["nation", "constituency"] } },
          {
            projection: { _id: 1, countryId: 1, population: 1 },
          }
        )
        .toArray(),
      stateMetricsCollection<EmissionsRow>(db)
        .find({}, { projection: { _id: 1, "environment.carbonEmissions.value": 1 } })
        .toArray(),
      politicalMetricsCollection<PoliticalEnvRow>(db)
        .find({}, { projection: { _id: 1, values: 1 } })
        .toArray(),
      corporateSectorsCollection<PowerSectorRow>(db)
        .find(
          { sectorType: "energy" },
          {
            projection: {
              _id: 0,
              sectorType: 1,
              strategyId: 1,
              stateId: 1,
              countryId: 1,
              capitalStock: 1,
              revenue: 1,
            },
          }
        )
        .toArray(),
      spendingProvider(db, { turn }),
      loadActiveAgencyNudgesByCountry(db, turn),
      // Opted-in worlds: carbon pricing, coal phase-out and clean power laws cut
      // what each country's regions emit.
      profile.broaderEffects ? loadTransitionPolicies(db) : null,
    ]);
  const cleanShareByCountry = summarisePowerFleet(powerSectors).cleanShareByCountry;
  const regionById = new Map(
    regions
      .filter((region) => !NATIONAL_SCOPE_IDS.has(region._id))
      .map((region) => [region._id, region])
  );
  const legacyById = new Map(metrics.map((metric) => [metric._id, metric]));
  const politicalById = new Map(politicalDocs.map((doc) => [doc._id, doc]));
  const observationIds = new Set<string>([...legacyById.keys(), ...politicalById.keys()]);
  const measured = populationWeightedEmissions(
    [...observationIds].map((id) => {
      const region = regionById.get(id);
      const legacyVal = legacyById.get(id)?.environment?.carbonEmissions?.value;
      const stewardship = politicalById.get(id)?.values?.["environment.stewardship"];
      const politicalEmissions =
        typeof stewardship === "number" && Number.isFinite(stewardship)
          ? legacyValueFromPoliticalScore("environment", "carbonEmissions", stewardship)
          : null;
      const seedEmissions =
        typeof legacyVal === "number" && Number.isFinite(legacyVal)
          ? legacyVal
          : politicalEmissions != null
            ? politicalEmissions *
              fleetEmissionsMultiplier(
                region?.countryId ? cleanShareByCountry.get(region.countryId) : undefined
              )
            : undefined;
      const agencyNudge = region?.countryId
        ? (agencies.get(region.countryId)?.get("carbonEmissions") ?? 0)
        : 0;
      const policyCut =
        transitionPolicies && region?.countryId
          ? policyEmissionsCut(transitionPolicies.get(region.countryId) ?? NO_TRANSITION_POLICY)
          : 0;
      return {
        population: region?.population ?? 0,
        tonsPerCapita:
          typeof seedEmissions === "number" && Number.isFinite(seedEmissions)
            ? effectiveEmissions(
                seedEmissions,
                spending.perCapitaByRegion.get(id)?.environment ?? 0,
                agencyNudge
              ) *
              (1 - policyCut)
            : Number.NaN,
      };
    })
  );
  if (measured === null) return oldPressure;

  // Existing saves start measuring now; a new world's first year accrues once.
  const years = prior
    ? Math.max(0, (turn - prior.lastMeasuredTurn) / TURNS_PER_YEAR)
    : turn === TURNS_PER_YEAR
      ? 1
      : 0;
  const next = advanceClimateExposure(oldPressure, measured, years, profile);
  await collection.updateOne(
    { _id: "world" },
    {
      $set: {
        pressure: next.pressure,
        globalTonsPerCapita: next.globalTonsPerCapita,
        lastMeasuredTurn: turn,
      },
    },
    { upsert: true }
  );
  return next.pressure;
}
