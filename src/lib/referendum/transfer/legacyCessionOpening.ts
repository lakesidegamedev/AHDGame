import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { regionDemographicsCollection } from "@/lib/db/repositories/regionDemographics";
import { resetLawOpeningBoardsCollection } from "@/lib/db/repositories/resetLawOpeningBoards";
import { resetMetricSnapshotsCollection } from "@/lib/db/repositories/resetMetricSnapshots";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { statesCollection } from "@/lib/db/repositories/states";
import { getLaw } from "@/lib/politicalLegislation/catalog";
import { legacyUnitFromPoliticalScore } from "@/lib/politicalLegislation/legacyUnitBands";
import { politicalValueForLegacyMetric } from "@/lib/politicalLegislation/marginAdapter";
import type { ResetRegionalOpeningBoard } from "@/lib/resetFinance/rules/regionalOpeningBoard";
import type { ResetCountry } from "@/lib/resetLegislation/fundingOwner";
import {
  buildResetLawOpeningBoard,
  type ResetLawOpeningBoard,
} from "@/lib/resetLegislation/rules/openingBoard";
import { primaryMetrics } from "@/lib/resetMetrics/catalog";
import type { OpeningMetricObservation } from "@/lib/resetMetrics/rules/openingObservation";
import { periodLifeExpectancy } from "@/lib/resetMetrics/rules/periodLifeExpectancy";
import { provisionalRegionalOpening } from "@/lib/resetMetrics/rules/provisionalOpening";
import {
  buildResetMetricSnapshot,
  type ResetMetricSnapshot,
} from "@/lib/resetMetrics/rules/snapshot";
import { metricNumbers } from "@/lib/resetVersions/modeledSeedInputs";
import { modeledLawFamily } from "@/lib/resetVersions/rules/modeledLawFamily";
import { modeledRegionalObservations } from "@/lib/resetVersions/rules/modeledMetrics";

interface LegacyCessionSource {
  regionId: string;
  fromCountryId: CountryId;
  toCountryId: ResetCountry;
  worldId: string;
  currentTurn: number;
  currentYear: number;
  preset: string;
  scale: number;
}

/** Use the recipient's published regional model for outcomes the legacy system did not collect. */
async function receivingRegionalProxies(db: Db, source: LegacyCessionSource) {
  const rows = await resetMetricSnapshotsCollection<ResetMetricSnapshot>(db)
    .find({ worldId: source.worldId, countryId: source.toCountryId, scope: "regional" })
    .project<Pick<ResetMetricSnapshot, "regionId" | "observations">>({
      regionId: 1,
      observations: 1,
    })
    .toArray();
  const populations = await statesCollection(db)
    .find({ countryId: source.toCountryId }, { projection: { _id: 1, population: 1 } })
    .toArray();
  const weights = new Map(populations.map((row) => [row._id, row.population]));
  const proxies: Record<string, OpeningMetricObservation> = {};
  for (const metric of primaryMetrics) {
    let total = 0;
    let population = 0;
    for (const row of rows) {
      const observation = row.observations[metric.id];
      const weight = weights.get(row.regionId ?? "") ?? 0;
      if (observation?.value == null || !Number.isFinite(observation.value) || weight <= 0)
        continue;
      total += observation.value * weight;
      population += weight;
    }
    if (!population) continue;
    proxies[metric.id] = {
      metricId: metric.id,
      path: metric.path,
      owner: metric.owner,
      value: total / population / (metric.id === "02" ? source.scale : 1),
      status: "proxy",
      source: "Population-weighted published metrics from the receiving country's regions",
      note: "Temporary estimate for an outcome the previous regional system did not measure.",
    };
  }
  return proxies;
}

/** Start the receiving book using the region's live legacy stocks and cohorts. */
export async function legacyCessionMetric(db: Db, source: LegacyCessionSource) {
  const { regionId, fromCountryId, toCountryId, worldId, currentTurn, currentYear, preset } =
    source;
  const region = await statesCollection(db).findOne({ _id: regionId, countryId: fromCountryId });
  const cohorts = await regionDemographicsCollection(db).findOne({ _id: regionId });
  const macro = await macroMetricsCollection(db).findOne({ _id: regionId });
  const political = await politicalMetricsCollection(db).findOne({ _id: regionId });
  if (!region || !cohorts?.ages || (!macro && !political)) {
    throw new Error(`Missing live legacy observations for ${fromCountryId}:${regionId}`);
  }
  const values = metricNumbers(macro ?? {});
  const paths = new Set([
    ...primaryMetrics.map((metric) => metric.path),
    "education.testPerformance",
    "healthcare.physicianRate",
    "healthcare.nhsWaitingTime",
    "healthcare.hseWaitingListMonths",
    "publicSafety.crimeRate",
    "publicSafety.violentCrimeRate",
  ]);
  for (const path of paths) {
    if (values[path] !== undefined || !political) continue;
    const [category, metric] = path.split(".");
    const score = politicalValueForLegacyMetric(political.values, category, metric);
    const measured = score === null ? null : legacyUnitFromPoliticalScore(path, score);
    if (measured !== null) values[path] = measured;
  }
  const value = (path: string) => values[path] ?? null;
  const receivingProxies = await receivingRegionalProxies(db, source);
  const birthRateIndex = value("population.birthRate");
  const migrationRate = value("population.migrationRate");
  const lifeExpectancy = value("healthcare.lifeExpectancy") ?? receivingProxies["20"]?.value;
  const growth = value("population.populationGrowth") ?? receivingProxies["54"]?.value;
  if (
    birthRateIndex === null ||
    migrationRate === null ||
    lifeExpectancy == null ||
    growth == null
  ) {
    throw new Error(`Missing live cohort policy for ${fromCountryId}:${regionId}`);
  }
  // The devolved countries use the same calibration family as their parent.
  const proxyCountry =
    countryHasFeature("scoSeeds", toCountryId) || countryHasFeature("walSeeds", toCountryId)
      ? "UK"
      : toCountryId;
  const proxies = provisionalRegionalOpening(
    proxyCountry,
    [
      {
        regionId,
        population: region.population,
        medianIncome: value("economic.medianIncome"),
        costOfLiving: value("economic.costOfLiving"),
        rdIntensity: value("economic.rdIntensity"),
        workforceSkill: value("education.workforceSkill"),
        universityEnrollment: value("education.universityEnrollment"),
        uninsuredRate: value("healthcare.uninsuredRate"),
        physicianRate: value("healthcare.physicianRate"),
        publicHealthPreparedness: value("healthcare.publicHealthPreparedness"),
        lifeExpectancy,
        housingAffordability: value("social.housingAffordability"),
        publicTrust: value("governance.publicTrust"),
        populationGrowth: growth,
      },
    ],
    { lifeYears: lifeExpectancy, growthPercent: growth },
    `${currentYear} treaty transfer`
  );
  for (const [id, observation] of Object.entries(proxies.get(regionId) ?? {})) {
    if (observation.value !== null) receivingProxies[id] = observation;
  }
  const observations = modeledRegionalObservations({
    values,
    ages: cohorts.ages,
    proxies: receivingProxies,
    referenceTestScore: value("education.testPerformance"),
    source: "Live measurements carried into a new regional book",
    fromTurn: currentTurn,
    label: `${currentYear} treaty transfer`,
    notePrefix: "Regional baseline inherited at cession.",
    regionLabel: `${fromCountryId}:${regionId}`,
    preserveProxySources: true,
  });
  const snapshot = buildResetMetricSnapshot({
    worldId,
    countryId: toCountryId,
    regionId,
    sourceTurn: currentTurn,
    observations,
  });
  const openingValues = Object.fromEntries(
    Object.entries(snapshot.observations).map(([id, observation]) => [id, observation.value!])
  );
  return {
    ...snapshot,
    openingValues,
    modeledOpening: {
      preset,
      year: currentYear,
      birthRateIndex,
      migrationRate,
      life: {
        openingYears: lifeExpectancy,
        modeledYears: periodLifeExpectancy({
          lifeExpectancy,
          preventableMortality: openingValues["19"],
        }),
      },
    },
  };
}

/** Carry the settled regional envelope and link the existing enacted obligations. */
export async function legacyCessionLawAndFinance(db: Db, source: LegacyCessionSource) {
  const { regionId, fromCountryId, toCountryId, worldId, currentTurn, currentYear, preset } =
    source;
  const budget = await stateBudgetsCollection(db).findOne({
    stateId: regionId,
    countryId: fromCountryId,
  });
  if (!budget || !Number.isFinite(budget.spending.total) || budget.spending.total < 0) {
    throw new Error(`Missing live regional budget for ${fromCountryId}:${regionId}`);
  }
  const active = await enactedLawsCollection(db)
    .find({
      stateId: regionId,
      countryId: fromCountryId,
      scope: "state",
      repealedAt: { $exists: false },
    })
    .toArray();
  const families = active.map((law) => {
    const definition = getLaw(law.legislationTypeId);
    return { law, familyId: definition ? modeledLawFamily(definition) : undefined };
  });
  const receivingBook = await resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db).findOne({
    worldId,
    countryId: toCountryId,
    scope: "regional",
  });
  if (!receivingBook) throw new Error(`Missing regional law vocabulary for ${toCountryId}`);
  const law = buildResetLawOpeningBoard({
    worldId,
    countryId: toCountryId,
    regionId,
    sourceTurn: currentTurn,
    modeled: true,
    modeledOpening: { preset, year: currentYear },
    references: Object.values(receivingBook.references).map((reference) => {
      const local = families
        .filter((row) => row.familyId === reference.familyId)
        .map((row) => row.law);
      return {
        key: `${toCountryId}:regional:${reference.familyId}`,
        country: toCountryId,
        scope: "regional",
        familyId: reference.familyId,
        status: "treaty-transfer",
        currentLaw: local.length
          ? local.map((law) => law.title).join("; ")
          : "Existing regional services continue",
        legalNote:
          "Existing enactments and their funding follow the region into the receiving country.",
        sourceComponents: [],
      };
    }),
  });
  const fiscal: ResetRegionalOpeningBoard = {
    _id: `${toCountryId}:${regionId}`,
    worldId,
    countryId: toCountryId,
    regionId,
    sourceTurn: currentTurn,
    annualSpending: budget.spending.total,
    familyOwned: 0,
    otherExistingServices: budget.spending.total,
    allocatedClaims: [],
    estimateKind: "proportional-source-pool",
  };
  return { law, fiscal };
}
