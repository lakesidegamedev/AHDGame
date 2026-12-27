import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildModernMetricPreset2027 } from "@/lib/seeds/shared/modernMetricPreset2027";

const mv = (value: number) => ({ value });

/**
 * Ireland 2027 metric-preset overlay (continuity calibration, EUR).
 * Anchored to the 2027 national figures: 3.7% real growth, 30.8% debt/GDP
 * and a 1.43% surplus, with Dublin/commuter-belt income and cost-of-living
 * tilts. Gameplay projections, not official 2027 observations.
 */
const NATIONAL_2027: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(4.3),
    medianIncome: mv(44000),
    gdpGrowth: mv(3.7),
    povertyRate: mv(13),
    costOfLiving: mv(108),
    smallBusinessFormation: mv(6),
    laborParticipation: mv(64),
    matchingFriction: mv(6),
    tradeBalance: mv(0),
    productivityGrowth: mv(1),
    rdIntensity: mv(1.8),
    exportDependency: mv(120),
    manufacturingCompetitiveness: mv(78),
  },
  education: {
    highSchoolGradRate: mv(92),
    testPerformance: mv(88),
    educationSpending: mv(11000),
    literacyRate: mv(99),
    workforceSkill: mv(70),
    apprenticeshipRate: mv(5),
  },
  healthcare: {
    uninsuredRate: mv(1),
    affordabilityIndex: mv(72),
    physicianRate: mv(3.2),
    lifeExpectancy: mv(82.8),
    preventableMortality: mv(220),
    publicHealthPreparedness: mv(68),
  },
  infrastructure: {
    roadCondition: mv(75),
    broadbandAccess: mv(92),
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
    renewableEnergy: mv(40),
    carbonEmissions: mv(7.0),
    recyclingRate: mv(48),
    climateResilience: mv(60),
    protectedLand: mv(15),
  },
  social: {
    socialMobility: mv(60),
    incomeInequality: mv(30),
    homelessnessRate: mv(2),
    foodInsecurity: mv(6),
    civicParticipation: mv(55),
    socialCohesion: mv(55),
    housingSupplyGrowth: mv(2.0),
  },
  governance: {
    governmentTransparency: mv(75),
    budgetBalance: mv(1.43),
    debtToGdp: mv(30.8),
    corruptionIndex: mv(23),
    voterTurnout: mv(69),
    publicTrust: mv(55),
    coDeterminationQuality: mv(50),
  },
  population: {
    populationGrowth: mv(1.2),
    urbanizationRate: mv(64),
    medianAge: mv(39),
    migrationRate: mv(5.5),
  },
  mediaInformation: {
    mediaPolarization: mv(40),
    disinformationRisk: mv(35),
    pressFreedom: mv(84),
    socialMediaSentiment: mv(0),
    newsTrust: mv(45),
  },
};

const REGION_IDS = ["DUB", "KIL", "MID", "WEX", "LIM", "COR", "GAL", "DON"] as const;

const TILTS_2027: Record<string, Record<string, number>> = {
  DUB: {
    "economic.medianIncome": 54000,
    "economic.unemploymentRate": 4.0,
    "economic.costOfLiving": 122,
    "economic.povertyRate": 15,
    "education.educationSpending": 12500,
    "healthcare.lifeExpectancy": 82.5,
    "infrastructure.broadbandAccess": 96,
    "population.urbanizationRate": 90,
    "population.medianAge": 37,
    "population.migrationRate": 8.5,
    "environment.airQuality": 45,
  },
  KIL: {
    "economic.medianIncome": 44000,
    "economic.costOfLiving": 104,
    "population.urbanizationRate": 52,
    "population.migrationRate": 4.0,
  },
  MID: {
    "economic.medianIncome": 38000,
    "economic.costOfLiving": 94,
    "economic.povertyRate": 17,
    "population.urbanizationRate": 42,
    "population.medianAge": 42,
    "population.migrationRate": 2.0,
  },
  WEX: {
    "economic.medianIncome": 38000,
    "economic.costOfLiving": 95,
    "economic.povertyRate": 16,
    "population.urbanizationRate": 44,
    "population.medianAge": 42,
    "population.migrationRate": 2.4,
  },
  LIM: {
    "economic.medianIncome": 40000,
    "economic.costOfLiving": 98,
    "population.urbanizationRate": 58,
    "population.migrationRate": 3.2,
  },
  COR: {
    "economic.medianIncome": 47000,
    "economic.costOfLiving": 106,
    "population.urbanizationRate": 66,
    "population.migrationRate": 4.8,
  },
  GAL: {
    "economic.medianIncome": 41000,
    "economic.costOfLiving": 100,
    "population.urbanizationRate": 50,
    "population.medianAge": 41,
    "population.migrationRate": 3.0,
  },
  DON: {
    "economic.medianIncome": 34000,
    "economic.costOfLiving": 92,
    "economic.povertyRate": 18,
    "population.urbanizationRate": 38,
    "population.medianAge": 43,
    "population.migrationRate": 1.2,
  },
};

export const ieMetricPresets2027: MetricPresetBundle = buildModernMetricPreset2027(
  "IE",
  REGION_IDS,
  NATIONAL_2027,
  TILTS_2027
);

export default ieMetricPresets2027;
