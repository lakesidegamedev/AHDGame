import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildModernMetricPreset2027 } from "@/lib/seeds/shared/modernMetricPreset2027";

const mv = (value: number) => ({ value });

/**
 * Spain 2027 metric-preset overlay (continuity calibration, EUR).
 * Anchored to the 2027 national figures: 1.8% real growth, 95.2% debt/GDP
 * and a 2.29% deficit, with Madrid/Catalonia/Basque income and coastal/
 * interior divides. Gameplay projections, not official 2027 observations.
 */
const NATIONAL_2027: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(10.2),
    medianIncome: mv(33000),
    gdpGrowth: mv(1.8),
    povertyRate: mv(20),
    costOfLiving: mv(95),
    smallBusinessFormation: mv(6),
    laborParticipation: mv(64),
    matchingFriction: mv(6),
    tradeBalance: mv(0),
    productivityGrowth: mv(1),
    rdIntensity: mv(1.5),
    exportDependency: mv(34),
    manufacturingCompetitiveness: mv(72),
  },
  education: {
    highSchoolGradRate: mv(86),
    testPerformance: mv(94),
    educationSpending: mv(9800),
    literacyRate: mv(99),
    workforceSkill: mv(70),
    apprenticeshipRate: mv(5),
  },
  healthcare: {
    uninsuredRate: mv(1),
    affordabilityIndex: mv(72),
    physicianRate: mv(4.0),
    lifeExpectancy: mv(83.7),
    preventableMortality: mv(220),
    publicHealthPreparedness: mv(68),
  },
  infrastructure: {
    roadCondition: mv(75),
    broadbandAccess: mv(94),
    publicTransit: mv(65),
    waterQuality: mv(82),
    powerGridReliability: mv(99.4),
    infrastructureInvestmentGap: mv(25),
  },
  publicSafety: {
    crimeRate: mv(3000),
    violentCrimeRate: mv(60),
    policePerCapita: mv(3),
    incarcerationRate: mv(100),
    recidivismRate: mv(40),
    publicSafetyConfidence: mv(58),
  },
  environment: {
    airQuality: mv(50),
    renewableEnergy: mv(48),
    carbonEmissions: mv(5.0),
    recyclingRate: mv(55),
    climateResilience: mv(60),
    protectedLand: mv(15),
  },
  social: {
    socialMobility: mv(50),
    incomeInequality: mv(34),
    homelessnessRate: mv(2),
    foodInsecurity: mv(6),
    civicParticipation: mv(55),
    socialCohesion: mv(55),
    housingSupplyGrowth: mv(2.0),
  },
  governance: {
    governmentTransparency: mv(52),
    budgetBalance: mv(-2.29),
    debtToGdp: mv(95.2),
    corruptionIndex: mv(40),
    voterTurnout: mv(70),
    publicTrust: mv(45),
    coDeterminationQuality: mv(50),
  },
  population: {
    populationGrowth: mv(0.9),
    urbanizationRate: mv(76),
    medianAge: mv(46),
    migrationRate: mv(4.0),
  },
  mediaInformation: {
    mediaPolarization: mv(52),
    disinformationRisk: mv(35),
    pressFreedom: mv(72),
    socialMediaSentiment: mv(0),
    newsTrust: mv(45),
  },
};

const REGION_IDS = [
  "ES_MAD",
  "ES_CAT",
  "ES_AND",
  "ES_VAL",
  "ES_PVB",
  "ES_GAL",
  "ES_NOR",
  "ES_CEN",
] as const;

const TILTS_2027: Record<string, Record<string, number>> = {
  ES_MAD: {
    "economic.medianIncome": 40000,
    "economic.unemploymentRate": 8.5,
    "economic.gdpGrowth": 2.4,
    "economic.costOfLiving": 112,
    "economic.povertyRate": 17,
    "population.urbanizationRate": 88,
    "population.medianAge": 44,
    "population.migrationRate": 7,
  },
  ES_CAT: {
    "economic.medianIncome": 38000,
    "economic.unemploymentRate": 8.2,
    "economic.gdpGrowth": 2.0,
    "economic.costOfLiving": 110,
    "economic.povertyRate": 16,
    "economic.rdIntensity": 2.0,
    "economic.exportDependency": 42,
    "population.urbanizationRate": 84,
    "population.migrationRate": 6,
  },
  ES_AND: {
    "economic.medianIncome": 25000,
    "economic.unemploymentRate": 16.5,
    "economic.gdpGrowth": 1.2,
    "economic.costOfLiving": 88,
    "economic.povertyRate": 32,
    "education.educationSpending": 8500,
    "population.urbanizationRate": 68,
    "population.medianAge": 44,
    "population.migrationRate": 1.5,
  },
  ES_VAL: {
    "economic.medianIncome": 29000,
    "economic.unemploymentRate": 13.0,
    "economic.gdpGrowth": 1.6,
    "economic.costOfLiving": 93,
    "economic.povertyRate": 25,
    "population.urbanizationRate": 74,
    "population.medianAge": 45,
    "population.migrationRate": 4,
  },
  ES_PVB: {
    "economic.medianIncome": 36000,
    "economic.unemploymentRate": 9.0,
    "economic.gdpGrowth": 1.6,
    "economic.costOfLiving": 104,
    "economic.povertyRate": 17,
    "economic.rdIntensity": 1.8,
    "population.urbanizationRate": 80,
    "population.medianAge": 46,
    "population.migrationRate": 3,
  },
  ES_GAL: {
    "economic.medianIncome": 26000,
    "economic.unemploymentRate": 12.0,
    "economic.gdpGrowth": 1.2,
    "economic.costOfLiving": 88,
    "economic.povertyRate": 25,
    "population.urbanizationRate": 55,
    "population.medianAge": 49,
    "population.migrationRate": 0.2,
  },
  ES_NOR: {
    "economic.medianIncome": 31000,
    "economic.unemploymentRate": 9.5,
    "economic.gdpGrowth": 1.3,
    "economic.costOfLiving": 96,
    "economic.povertyRate": 20,
    "population.urbanizationRate": 70,
    "population.medianAge": 48,
    "population.migrationRate": 0.8,
  },
  ES_CEN: {
    "economic.medianIncome": 28000,
    "economic.unemploymentRate": 12.5,
    "economic.gdpGrowth": 1.2,
    "economic.costOfLiving": 91,
    "economic.povertyRate": 25,
    "population.urbanizationRate": 62,
    "population.medianAge": 47,
    "population.migrationRate": 1.0,
  },
};

export const esMetricPresets2027: MetricPresetBundle = buildModernMetricPreset2027(
  "ES",
  REGION_IDS,
  NATIONAL_2027,
  TILTS_2027
);

export default esMetricPresets2027;
