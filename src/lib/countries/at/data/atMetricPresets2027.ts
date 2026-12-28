import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildModernMetricPreset2027 } from "@/lib/seeds/shared/modernMetricPreset2027";

const mv = (value: number) => ({ value });

/**
 * Austria 2027 metric-preset overlay (continuity calibration, EUR).
 * Anchored to the 2027 national figures: 0.9% real growth, 82.3% debt/GDP
 * and a 3.85% deficit, with Vienna's size/diversity and Alpine regions'
 * income and ageing tilts. Gameplay projections, not official observations.
 */
const NATIONAL_2027: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(5.8),
    medianIncome: mv(38000),
    gdpGrowth: mv(0.9),
    povertyRate: mv(15),
    costOfLiving: mv(102),
    smallBusinessFormation: mv(6),
    laborParticipation: mv(64),
    matchingFriction: mv(6),
    tradeBalance: mv(0),
    productivityGrowth: mv(1),
    rdIntensity: mv(2.4),
    exportDependency: mv(45),
    manufacturingCompetitiveness: mv(78),
  },
  education: {
    highSchoolGradRate: mv(86),
    testPerformance: mv(95),
    educationSpending: mv(12000),
    literacyRate: mv(99),
    workforceSkill: mv(70),
    apprenticeshipRate: mv(5),
  },
  healthcare: {
    uninsuredRate: mv(1),
    affordabilityIndex: mv(72),
    physicianRate: mv(4.8),
    lifeExpectancy: mv(82.6),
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
    renewableEnergy: mv(60),
    carbonEmissions: mv(4.0),
    recyclingRate: mv(60),
    climateResilience: mv(60),
    protectedLand: mv(15),
  },
  social: {
    socialMobility: mv(58),
    incomeInequality: mv(30),
    homelessnessRate: mv(2),
    foodInsecurity: mv(6),
    civicParticipation: mv(55),
    socialCohesion: mv(55),
    housingSupplyGrowth: mv(2.0),
  },
  governance: {
    governmentTransparency: mv(68),
    budgetBalance: mv(-3.85),
    debtToGdp: mv(82.3),
    corruptionIndex: mv(22),
    voterTurnout: mv(76),
    publicTrust: mv(58),
    coDeterminationQuality: mv(50),
  },
  population: {
    populationGrowth: mv(0.4),
    urbanizationRate: mv(70),
    medianAge: mv(44),
    migrationRate: mv(2.5),
  },
  mediaInformation: {
    mediaPolarization: mv(42),
    disinformationRisk: mv(35),
    pressFreedom: mv(78),
    socialMediaSentiment: mv(0),
    newsTrust: mv(45),
  },
};

const REGION_IDS = ["AT_VIE", "AT_NOE", "AT_OOE", "AT_STK", "AT_TYR"] as const;

const TILTS_2027: Record<string, Record<string, number>> = {
  AT_VIE: {
    "economic.medianIncome": 42000,
    "economic.unemploymentRate": 7.0,
    "economic.gdpGrowth": 0.8,
    "economic.costOfLiving": 112,
    "economic.povertyRate": 18,
    "education.educationSpending": 13000,
    "population.urbanizationRate": 94,
    "population.medianAge": 42,
    "population.migrationRate": 5.0,
  },
  AT_NOE: {
    "economic.medianIncome": 35000,
    "economic.unemploymentRate": 5.8,
    "economic.gdpGrowth": 0.8,
    "economic.costOfLiving": 97,
    "economic.povertyRate": 15,
    "population.urbanizationRate": 58,
    "population.medianAge": 46,
    "population.migrationRate": 2.0,
  },
  AT_OOE: {
    "economic.medianIncome": 36000,
    "economic.unemploymentRate": 5.2,
    "economic.gdpGrowth": 0.9,
    "economic.costOfLiving": 98,
    "economic.povertyRate": 14,
    "population.urbanizationRate": 62,
    "population.medianAge": 45,
    "population.migrationRate": 2.2,
  },
  AT_STK: {
    "economic.medianIncome": 34000,
    "economic.unemploymentRate": 6.0,
    "economic.gdpGrowth": 0.7,
    "economic.costOfLiving": 96,
    "economic.povertyRate": 16,
    "population.urbanizationRate": 58,
    "population.medianAge": 46,
    "population.migrationRate": 1.5,
  },
  AT_TYR: {
    "economic.medianIncome": 35000,
    "economic.unemploymentRate": 4.8,
    "economic.gdpGrowth": 1.1,
    "economic.costOfLiving": 101,
    "economic.povertyRate": 13,
    "population.urbanizationRate": 56,
    "population.medianAge": 44,
    "population.migrationRate": 2.4,
  },
};

export const atMetricPresets2027: MetricPresetBundle = buildModernMetricPreset2027(
  "AT",
  REGION_IDS,
  NATIONAL_2027,
  TILTS_2027
);

export default atMetricPresets2027;
