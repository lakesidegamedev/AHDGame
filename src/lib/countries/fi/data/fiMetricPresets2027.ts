import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildModernMetricPreset2027 } from "@/lib/seeds/shared/modernMetricPreset2027";

const mv = (value: number) => ({ value });

/**
 * Finland 2027 metric-preset overlay (continuity calibration, EUR).
 * Anchored to the 2027 national figures: 1.4% real growth, 92.1% debt/GDP
 * and a 4.45% deficit, with Uusimaa growth and eastern/northern ageing
 * tilts. Gameplay projections, not official 2027 observations.
 */
const NATIONAL_2027: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(8.2),
    medianIncome: mv(37000),
    gdpGrowth: mv(1.4),
    povertyRate: mv(12),
    costOfLiving: mv(104),
    smallBusinessFormation: mv(6),
    laborParticipation: mv(64),
    matchingFriction: mv(6),
    tradeBalance: mv(0),
    productivityGrowth: mv(1),
    rdIntensity: mv(3.4),
    exportDependency: mv(42),
    manufacturingCompetitiveness: mv(82),
  },
  education: {
    highSchoolGradRate: mv(88),
    testPerformance: mv(94),
    educationSpending: mv(12500),
    literacyRate: mv(99),
    workforceSkill: mv(70),
    apprenticeshipRate: mv(5),
  },
  healthcare: {
    uninsuredRate: mv(1),
    affordabilityIndex: mv(72),
    physicianRate: mv(4.4),
    lifeExpectancy: mv(83.4),
    preventableMortality: mv(220),
    publicHealthPreparedness: mv(68),
  },
  infrastructure: {
    roadCondition: mv(75),
    broadbandAccess: mv(96),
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
    renewableEnergy: mv(55),
    carbonEmissions: mv(4.0),
    recyclingRate: mv(55),
    climateResilience: mv(60),
    protectedLand: mv(15),
  },
  social: {
    socialMobility: mv(62),
    incomeInequality: mv(28),
    homelessnessRate: mv(2),
    foodInsecurity: mv(6),
    civicParticipation: mv(55),
    socialCohesion: mv(55),
    housingSupplyGrowth: mv(2.0),
  },
  governance: {
    governmentTransparency: mv(76),
    budgetBalance: mv(-4.45),
    debtToGdp: mv(92.1),
    corruptionIndex: mv(12),
    voterTurnout: mv(74),
    publicTrust: mv(62),
    coDeterminationQuality: mv(50),
  },
  population: {
    populationGrowth: mv(0.4),
    urbanizationRate: mv(74),
    medianAge: mv(43),
    migrationRate: mv(2.0),
  },
  mediaInformation: {
    mediaPolarization: mv(35),
    disinformationRisk: mv(35),
    pressFreedom: mv(86),
    socialMediaSentiment: mv(0),
    newsTrust: mv(45),
  },
};

const REGION_IDS = ["FI_UUS", "FI_SW", "FI_HAM", "FI_EAS", "FI_OST", "FI_LAP"] as const;

const TILTS_2027: Record<string, Record<string, number>> = {
  FI_UUS: {
    "economic.medianIncome": 44000,
    "economic.unemploymentRate": 7.0,
    "economic.gdpGrowth": 1.7,
    "economic.costOfLiving": 112,
    "economic.povertyRate": 12,
    "economic.rdIntensity": 4.0,
    "population.urbanizationRate": 88,
    "population.medianAge": 40,
    "population.migrationRate": 5.5,
  },
  FI_SW: {
    "economic.medianIncome": 35000,
    "economic.unemploymentRate": 8.5,
    "economic.gdpGrowth": 1.3,
    "economic.costOfLiving": 101,
    "economic.povertyRate": 12,
    "population.urbanizationRate": 70,
    "population.medianAge": 44,
    "population.migrationRate": 1.6,
  },
  FI_HAM: {
    "economic.medianIncome": 33000,
    "economic.unemploymentRate": 9.0,
    "economic.gdpGrowth": 1.2,
    "economic.costOfLiving": 98,
    "economic.povertyRate": 14,
    "population.urbanizationRate": 66,
    "population.medianAge": 44,
    "population.migrationRate": 1.2,
  },
  FI_EAS: {
    "economic.medianIncome": 28000,
    "economic.unemploymentRate": 11.0,
    "economic.gdpGrowth": 0.9,
    "economic.costOfLiving": 90,
    "economic.povertyRate": 18,
    "population.urbanizationRate": 52,
    "population.medianAge": 48,
    "population.migrationRate": -0.4,
  },
  FI_OST: {
    "economic.medianIncome": 30000,
    "economic.unemploymentRate": 9.8,
    "economic.gdpGrowth": 1.1,
    "economic.costOfLiving": 92,
    "economic.povertyRate": 16,
    "population.urbanizationRate": 54,
    "population.medianAge": 45,
    "population.migrationRate": 0.2,
  },
  FI_LAP: {
    "economic.medianIncome": 31000,
    "economic.unemploymentRate": 10.2,
    "economic.gdpGrowth": 1.0,
    "economic.costOfLiving": 94,
    "economic.povertyRate": 16,
    "population.urbanizationRate": 52,
    "population.medianAge": 46,
    "population.migrationRate": -0.2,
  },
};

export const fiMetricPresets2027: MetricPresetBundle = buildModernMetricPreset2027(
  "FI",
  REGION_IDS,
  NATIONAL_2027,
  TILTS_2027
);

export default fiMetricPresets2027;
