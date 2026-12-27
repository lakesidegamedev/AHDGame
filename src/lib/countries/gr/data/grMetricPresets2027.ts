import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildModernMetricPreset2027 } from "@/lib/seeds/shared/modernMetricPreset2027";

const mv = (value: number) => ({ value });

/**
 * Greece 2027 metric-preset overlay (continuity calibration, EUR).
 * Anchored to the 2027 national figures: 1.8% real growth, 128.7% debt/GDP
 * and a 0.65% deficit, with Attica vs mainland/island income and ageing
 * tilts. Gameplay projections, not official 2027 observations.
 */
const NATIONAL_2027: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(9.0),
    medianIncome: mv(24000),
    gdpGrowth: mv(1.8),
    povertyRate: mv(22),
    costOfLiving: mv(92),
    smallBusinessFormation: mv(6),
    laborParticipation: mv(64),
    matchingFriction: mv(6),
    tradeBalance: mv(0),
    productivityGrowth: mv(1),
    rdIntensity: mv(1.2),
    exportDependency: mv(25),
    manufacturingCompetitiveness: mv(62),
  },
  education: {
    highSchoolGradRate: mv(84),
    testPerformance: mv(94),
    educationSpending: mv(7500),
    literacyRate: mv(99),
    workforceSkill: mv(70),
    apprenticeshipRate: mv(5),
  },
  healthcare: {
    uninsuredRate: mv(1),
    affordabilityIndex: mv(72),
    physicianRate: mv(4.0),
    lifeExpectancy: mv(82.5),
    preventableMortality: mv(220),
    publicHealthPreparedness: mv(68),
  },
  infrastructure: {
    roadCondition: mv(75),
    broadbandAccess: mv(88),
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
    renewableEnergy: mv(50),
    carbonEmissions: mv(4.5),
    recyclingRate: mv(35),
    climateResilience: mv(60),
    protectedLand: mv(15),
  },
  social: {
    socialMobility: mv(42),
    incomeInequality: mv(38),
    homelessnessRate: mv(2),
    foodInsecurity: mv(6),
    civicParticipation: mv(55),
    socialCohesion: mv(55),
    housingSupplyGrowth: mv(2.0),
  },
  governance: {
    governmentTransparency: mv(45),
    budgetBalance: mv(-0.65),
    debtToGdp: mv(128.7),
    corruptionIndex: mv(48),
    voterTurnout: mv(68),
    publicTrust: mv(38),
    coDeterminationQuality: mv(50),
  },
  population: {
    populationGrowth: mv(-0.3),
    urbanizationRate: mv(72),
    medianAge: mv(46),
    migrationRate: mv(1.5),
  },
  mediaInformation: {
    mediaPolarization: mv(58),
    disinformationRisk: mv(35),
    pressFreedom: mv(62),
    socialMediaSentiment: mv(0),
    newsTrust: mv(45),
  },
};

const REGION_IDS = ["GR_ATT", "GR_MAC", "GR_THE", "GR_EPC", "GR_PEL", "GR_ISL"] as const;

const TILTS_2027: Record<string, Record<string, number>> = {
  GR_ATT: {
    "economic.medianIncome": 28000,
    "economic.unemploymentRate": 8.0,
    "economic.gdpGrowth": 2.2,
    "economic.costOfLiving": 102,
    "economic.povertyRate": 18,
    "population.urbanizationRate": 90,
    "population.medianAge": 45,
    "population.migrationRate": 3.0,
  },
  GR_MAC: {
    "economic.medianIncome": 20000,
    "economic.unemploymentRate": 11.0,
    "economic.gdpGrowth": 1.5,
    "economic.costOfLiving": 86,
    "economic.povertyRate": 25,
    "population.urbanizationRate": 58,
    "population.medianAge": 47,
    "population.migrationRate": 0.5,
  },
  GR_THE: {
    "economic.medianIncome": 20000,
    "economic.unemploymentRate": 11.5,
    "economic.gdpGrowth": 1.4,
    "economic.costOfLiving": 84,
    "economic.povertyRate": 26,
    "population.urbanizationRate": 54,
    "population.medianAge": 48,
    "population.migrationRate": 0.2,
  },
  GR_EPC: {
    "economic.medianIncome": 18000,
    "economic.unemploymentRate": 13.0,
    "economic.gdpGrowth": 1.2,
    "economic.costOfLiving": 80,
    "economic.povertyRate": 29,
    "population.urbanizationRate": 47,
    "population.medianAge": 50,
    "population.migrationRate": -0.4,
  },
  GR_PEL: {
    "economic.medianIncome": 18000,
    "economic.unemploymentRate": 13.5,
    "economic.gdpGrowth": 1.1,
    "economic.costOfLiving": 80,
    "economic.povertyRate": 29,
    "population.urbanizationRate": 50,
    "population.medianAge": 49,
    "population.migrationRate": -0.2,
  },
  GR_ISL: {
    "economic.medianIncome": 22000,
    "economic.unemploymentRate": 10.0,
    "economic.gdpGrowth": 1.7,
    "economic.costOfLiving": 88,
    "economic.povertyRate": 23,
    "population.urbanizationRate": 56,
    "population.medianAge": 48,
    "population.migrationRate": 1.0,
  },
};

export const grMetricPresets2027: MetricPresetBundle = buildModernMetricPreset2027(
  "GR",
  REGION_IDS,
  NATIONAL_2027,
  TILTS_2027
);

export default grMetricPresets2027;
