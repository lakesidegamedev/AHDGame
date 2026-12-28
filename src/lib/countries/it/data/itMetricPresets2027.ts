import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { itRegions } from "./itRegions";

/**
 * 2027 Italian Republic regional metric overlays (EUR, continuity calibration).
 *
 * Replaces the ~1979 First Republic lira baseline (`itStateMetrics`) on
 * `2027-default` while preserving 1953/1979/1991/2019 presets untouched.
 * Reflects Italy's North-South divide (Mezzogiorno), aging demographics,
 * sovereign debt ratio (137.6% aligned with `NATIONAL_FIGURES_2027.IT`),
 * modern SSN life expectancy (~83.6 yrs), broadband rollout, and industrial
 * strength in Lombardy/Piedmont/Veneto/Emilia-Romagna.
 */
const mv = (value: number) => ({ value });

const NATIONAL_2027: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(6.8),
    medianIncome: mv(34_500), // annual household disposable EUR, rounded estimate
    gdpGrowth: mv(0.6), // aligned with NATIONAL_FIGURES_2027.IT.realGrowth
    povertyRate: mv(19),
    costOfLiving: mv(100),
    smallBusinessFormation: mv(6.2),
    laborParticipation: mv(66.5),
    matchingFriction: mv(7),
    tradeBalance: mv(1.8),
    productivityGrowth: mv(0.5),
    rdIntensity: mv(1.45),
    exportDependency: mv(33),
    manufacturingCompetitiveness: mv(74),
  },
  education: {
    highSchoolGradRate: mv(82),
    testPerformance: mv(96),
    educationSpending: mv(10_200),
    literacyRate: mv(99),
    workforceSkill: mv(72),
    apprenticeshipRate: mv(5.5),
  },
  healthcare: {
    uninsuredRate: mv(1),
    affordabilityIndex: mv(78),
    physicianRate: mv(4.1),
    lifeExpectancy: mv(83.6),
    preventableMortality: mv(145),
    publicHealthPreparedness: mv(74),
  },
  infrastructure: {
    roadCondition: mv(72),
    broadbandAccess: mv(89),
    publicTransit: mv(70),
    waterQuality: mv(86),
    powerGridReliability: mv(99.5),
    infrastructureInvestmentGap: mv(22),
  },
  publicSafety: {
    crimeRate: mv(2_400),
    violentCrimeRate: mv(42),
    policePerCapita: mv(4.6),
    incarcerationRate: mv(102),
    recidivismRate: mv(38),
    publicSafetyConfidence: mv(62),
  },
  environment: {
    airQuality: mv(58),
    renewableEnergy: mv(44),
    carbonEmissions: mv(5.1),
    recyclingRate: mv(66),
    climateResilience: mv(60),
    protectedLand: mv(22),
  },
  social: {
    socialMobility: mv(50),
    incomeInequality: mv(33),
    homelessnessRate: mv(1.8),
    foodInsecurity: mv(5.5),
    civicParticipation: mv(64),
    socialCohesion: mv(58),
    housingSupplyGrowth: mv(0.8),
  },
  governance: {
    governmentTransparency: mv(56),
    budgetBalance: mv(-2.81), // aligned with NATIONAL_FIGURES_2027.IT.fiscal.overallBalance
    debtToGdp: mv(137.6), // aligned with NATIONAL_FIGURES_2027.IT.grossDebt
    corruptionIndex: mv(44),
    voterTurnout: mv(64),
    publicTrust: mv(42),
    coDeterminationQuality: mv(58),
  },
  population: {
    populationGrowth: mv(-0.2),
    urbanizationRate: mv(72),
    medianAge: mv(48.4),
    migrationRate: mv(2.4),
  },
  mediaInformation: {
    mediaPolarization: mv(54),
    disinformationRisk: mv(38),
    pressFreedom: mv(70),
    socialMediaSentiment: mv(46),
    newsTrust: mv(40),
  },
};

const baseProfile: StateMetrics = withUniformMetricSet({
  _id: "IT_2027_PROFILE",
  countryId: "IT",
  ...NATIONAL_2027,
  lastUpdated: new Date("2027-01-01T00:00:00.000Z"),
});

const baseFlat: Record<string, number> = {};
for (const [category, metrics] of Object.entries(baseProfile)) {
  if (!metrics || typeof metrics !== "object" || metrics instanceof Date) continue;
  for (const [key, metric] of Object.entries(metrics)) {
    if (
      typeof metric === "object" &&
      metric !== null &&
      "value" in metric &&
      typeof metric.value === "number" &&
      Number.isFinite(metric.value)
    ) {
      baseFlat[`${category}.${key}`] = metric.value;
    }
  }
}

const TILTS_2027: Record<string, Record<string, number>> = {
  IT_NW: {
    "economic.medianIncome": 42_500,
    "economic.unemploymentRate": 4.5,
    "economic.gdpGrowth": 0.9,
    "economic.povertyRate": 11,
    "economic.costOfLiving": 114,
    "economic.laborParticipation": 73,
    "economic.rdIntensity": 1.9,
    "economic.exportDependency": 42,
    "economic.manufacturingCompetitiveness": 84,
    "education.highSchoolGradRate": 86,
    "education.workforceSkill": 78,
    "healthcare.lifeExpectancy": 84.1,
    "infrastructure.broadbandAccess": 93,
    "infrastructure.publicTransit": 80,
    "infrastructure.roadCondition": 78,
    "environment.airQuality": 46,
    "environment.recyclingRate": 74,
    "population.urbanizationRate": 80,
    "population.medianAge": 49.0,
    "population.migrationRate": 4.2,
  },
  IT_NE: {
    "economic.medianIncome": 40_500,
    "economic.unemploymentRate": 4.1,
    "economic.gdpGrowth": 1.0,
    "economic.povertyRate": 10,
    "economic.costOfLiving": 106,
    "economic.laborParticipation": 74,
    "economic.rdIntensity": 1.85,
    "economic.exportDependency": 44,
    "economic.manufacturingCompetitiveness": 86,
    "education.highSchoolGradRate": 86,
    "education.workforceSkill": 77,
    "healthcare.lifeExpectancy": 84.4,
    "infrastructure.broadbandAccess": 92,
    "infrastructure.roadCondition": 79,
    "environment.renewableEnergy": 48,
    "environment.recyclingRate": 78,
    "population.urbanizationRate": 69,
    "population.medianAge": 48.8,
    "population.migrationRate": 4.0,
  },
  IT_TUS: {
    "economic.medianIncome": 36_000,
    "economic.unemploymentRate": 5.5,
    "economic.gdpGrowth": 0.7,
    "economic.povertyRate": 14,
    "economic.costOfLiving": 102,
    "economic.laborParticipation": 70,
    "economic.rdIntensity": 1.5,
    "economic.exportDependency": 35,
    "economic.manufacturingCompetitiveness": 76,
    "healthcare.lifeExpectancy": 84.2,
    "infrastructure.broadbandAccess": 90,
    "environment.renewableEnergy": 50,
    "environment.recyclingRate": 70,
    "population.urbanizationRate": 68,
    "population.medianAge": 49.5,
  },
  IT_LAZ: {
    "economic.medianIncome": 37_500,
    "economic.unemploymentRate": 6.6,
    "economic.gdpGrowth": 0.8,
    "economic.povertyRate": 16,
    "economic.costOfLiving": 110,
    "economic.laborParticipation": 69,
    "economic.rdIntensity": 1.75,
    "economic.exportDependency": 24,
    "economic.manufacturingCompetitiveness": 68,
    "education.highSchoolGradRate": 85,
    "education.workforceSkill": 76,
    "healthcare.lifeExpectancy": 83.7,
    "infrastructure.broadbandAccess": 92,
    "infrastructure.publicTransit": 74,
    "population.urbanizationRate": 84,
    "population.medianAge": 47.6,
    "population.migrationRate": 3.5,
  },
  IT_CAM: {
    "economic.medianIncome": 24_500,
    "economic.unemploymentRate": 13.8,
    "economic.gdpGrowth": 0.3,
    "economic.povertyRate": 32,
    "economic.costOfLiving": 90,
    "economic.laborParticipation": 53,
    "economic.rdIntensity": 1.1,
    "economic.exportDependency": 20,
    "economic.manufacturingCompetitiveness": 60,
    "education.highSchoolGradRate": 75,
    "education.workforceSkill": 63,
    "healthcare.lifeExpectancy": 82.1,
    "infrastructure.roadCondition": 60,
    "infrastructure.broadbandAccess": 84,
    "infrastructure.infrastructureInvestmentGap": 34,
    "publicSafety.violentCrimeRate": 56,
    "environment.recyclingRate": 54,
    "population.urbanizationRate": 73,
    "population.medianAge": 44.8,
    "population.migrationRate": -1.5,
  },
  IT_SUD: {
    "economic.medianIncome": 23_500,
    "economic.unemploymentRate": 12.6,
    "economic.gdpGrowth": 0.2,
    "economic.povertyRate": 34,
    "economic.costOfLiving": 86,
    "economic.laborParticipation": 54,
    "economic.rdIntensity": 0.9,
    "economic.exportDependency": 18,
    "economic.manufacturingCompetitiveness": 58,
    "education.highSchoolGradRate": 75,
    "education.workforceSkill": 62,
    "healthcare.lifeExpectancy": 82.8,
    "infrastructure.roadCondition": 62,
    "infrastructure.broadbandAccess": 82,
    "infrastructure.infrastructureInvestmentGap": 36,
    "environment.renewableEnergy": 56,
    "environment.recyclingRate": 56,
    "population.urbanizationRate": 58,
    "population.medianAge": 47.4,
    "population.migrationRate": -1.8,
  },
  IT_SIC: {
    "economic.medianIncome": 22_500,
    "economic.unemploymentRate": 14.5,
    "economic.gdpGrowth": 0.1,
    "economic.povertyRate": 36,
    "economic.costOfLiving": 87,
    "economic.laborParticipation": 51,
    "economic.rdIntensity": 0.85,
    "economic.exportDependency": 19,
    "economic.manufacturingCompetitiveness": 55,
    "education.highSchoolGradRate": 73,
    "education.workforceSkill": 61,
    "healthcare.lifeExpectancy": 82.3,
    "infrastructure.roadCondition": 58,
    "infrastructure.broadbandAccess": 81,
    "infrastructure.infrastructureInvestmentGap": 38,
    "publicSafety.violentCrimeRate": 52,
    "environment.renewableEnergy": 52,
    "environment.recyclingRate": 50,
    "population.urbanizationRate": 62,
    "population.medianAge": 46.8,
    "population.migrationRate": -1.6,
  },
  IT_SAR: {
    "economic.medianIncome": 26_000,
    "economic.unemploymentRate": 10.4,
    "economic.gdpGrowth": 0.3,
    "economic.povertyRate": 26,
    "economic.costOfLiving": 90,
    "economic.laborParticipation": 60,
    "economic.rdIntensity": 0.95,
    "economic.exportDependency": 21,
    "economic.manufacturingCompetitiveness": 60,
    "healthcare.lifeExpectancy": 83.2,
    "infrastructure.broadbandAccess": 83,
    "infrastructure.infrastructureInvestmentGap": 32,
    "environment.airQuality": 74,
    "environment.renewableEnergy": 55,
    "environment.recyclingRate": 72,
    "population.urbanizationRate": 57,
    "population.medianAge": 49.8,
    "population.migrationRate": -0.6,
  },
};

export const itMetricPresets2027: MetricPresetBundle = Object.fromEntries(
  itRegions.map((region) => {
    const id = String(region._id);
    return [id, { ...baseFlat, ...(TILTS_2027[id] ?? {}) }];
  })
);
