import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildMetricPreset } from "@/lib/seeds/shared/modernMetricPreset";

/**
 * GR 2019-default metric-preset overlay (continuity calibration).
 *
 * Anchored to observed 2019 national structure and the legacy game currency
 * used by the 2019 budget, with regional deviations projected from the authored
 * modern regional profile. Values are gameplay projections, not official 2019
 * regional observations.
 */
const mv = (value: number) => ({ value });

const NATIONAL_2019: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    commercialValueIndex: mv(100),
    costOfLiving: mv(86.67),
    economicFreedom: mv(47),
    exportDependency: mv(34),
    foodSecurity: mv(55),
    gdpGrowth: mv(1.9),
    laborParticipation: mv(60.5),
    manufacturingCompetitiveness: mv(62),
    matchingFriction: mv(6),
    medianIncome: mv(4770000),
    povertyRate: mv(17.9),
    productivityGrowth: mv(0.6),
    propertyValueIndex: mv(100),
    rdIntensity: mv(1.2),
    regulatoryBurden: mv(50),
    ruralRevitalization: mv(52.6),
    smallBusinessFormation: mv(6),
    tradeBalance: mv(0),
    tradeGrowth: mv(2.54),
    unemploymentRate: mv(17.3),
    wageGrowth: mv(2.58),
  },
  education: {
    academicPressure: mv(50),
    apprenticeshipRate: mv(5),
    educationSpending: mv(7500),
    gcseAttainment: mv(61.1),
    highSchoolGradRate: mv(84),
    literacyRate: mv(99),
    testPerformance: mv(94),
    universityEnrollment: mv(55),
    workforceSkill: mv(70),
  },
  environment: {
    airQuality: mv(50),
    carbonEmissions: mv(6),
    climateResilience: mv(60),
    energyTransitionProgress: mv(60),
    floodRisk: mv(10.8),
    naturalDisasterPreparedness: mv(60),
    nuclearSafety: mv(65),
    protectedLand: mv(15),
    recyclingRate: mv(35),
    renewableEnergy: mv(20),
  },
  governance: {
    borderSecurity: mv(55),
    budgetBalance: mv(-1.5),
    civilLiberties: mv(51.54),
    coDeterminationQuality: mv(50),
    corruptionIndex: mv(48),
    debtToGdp: mv(180.6),
    devolutionSatisfaction: mv(38),
    governmentTransparency: mv(45),
    militaryReadiness: mv(50),
    nationalPride: mv(50.6),
    publicTrust: mv(38),
    roboticsAdoption: mv(62),
    voterTurnout: mv(58),
  },
  healthcare: {
    affordabilityIndex: mv(72),
    elderCareQuality: mv(62.5),
    lifeExpectancy: mv(82),
    mentalHealthAccess: mv(50),
    nhsWaitingTime: mv(18),
    physicianRate: mv(4),
    preventableMortality: mv(220),
    publicHealthPreparedness: mv(68),
    socialCareQuality: mv(55),
    uninsuredRate: mv(1),
  },
  infrastructure: {
    broadbandAccess: mv(78),
    infrastructureInvestmentGap: mv(25),
    powerGridReliability: mv(99.4),
    publicTransit: mv(65),
    roadCondition: mv(75),
    transportEfficiency: mv(65),
    waterQuality: mv(82),
  },
  mediaInformation: {
    bbcTrust: mv(45),
    disinformationRisk: mv(35),
    mediaPolarization: mv(58),
    newsTrust: mv(45),
    pressFreedom: mv(62),
    socialMediaSentiment: mv(0),
    stateMediaControl: mv(34.2),
  },
  population: {
    birthRate: mv(42),
    demographicDecline: mv(50.6),
    medianAge: mv(45.5),
    migrationRate: mv(0.5),
    populationGrowth: mv(-0.5),
    urbanizationRate: mv(77.36),
  },
  publicSafety: {
    antiSocialBehaviourRate: mv(3.75),
    crimeRate: mv(3000),
    firearmRights: mv(30),
    incarcerationRate: mv(100),
    knifeCrimeRate: mv(0.6),
    policePerCapita: mv(3),
    publicSafetyConfidence: mv(58),
    recidivismRate: mv(40),
    violentCrimeRate: mv(60),
  },
  social: {
    childPoverty: mv(25.3),
    civicParticipation: mv(55),
    foodInsecurity: mv(6),
    foreignWorkerIntegration: mv(54.5),
    genderEquality: mv(52),
    homelessnessRate: mv(2),
    housingAffordability: mv(22.8),
    housingSupplyGrowth: mv(2),
    incomeInequality: mv(38),
    roughSleeping: mv(0.4),
    socialCohesion: mv(55),
    socialMobility: mv(42),
    workLifeBalance: mv(59),
  },
};

const REGION_IDS = ["GR_ATT", "GR_MAC", "GR_THE", "GR_EPC", "GR_PEL", "GR_ISL"] as const;

const TILTS_2019: Record<string, Record<string, number>> = {
  GR_ATT: {
    "economic.costOfLiving": 102,
    "economic.gdpGrowth": 2.58,
    "economic.medianIncome": 6360000,
    "economic.povertyRate": 10.9,
    "economic.unemploymentRate": 14.13,
    "population.medianAge": 42.67,
    "population.migrationRate": 2.82,
    "population.urbanizationRate": 100,
  },
  GR_MAC: {
    "economic.costOfLiving": 86,
    "economic.medianIncome": 4542857,
    "economic.unemploymentRate": 17.13,
    "population.medianAge": 44.67,
    "population.migrationRate": 0.32,
    "population.urbanizationRate": 77.83,
  },
  GR_THE: {
    "economic.costOfLiving": 84,
    "economic.gdpGrowth": 1.78,
    "economic.medianIncome": 4542857,
    "economic.povertyRate": 18.9,
    "economic.unemploymentRate": 17.63,
    "population.medianAge": 45.67,
    "population.migrationRate": 0.02,
    "population.urbanizationRate": 73.83,
  },
  GR_EPC: {
    "economic.costOfLiving": 80,
    "economic.gdpGrowth": 1.58,
    "economic.medianIncome": 4088571,
    "economic.povertyRate": 21.9,
    "economic.unemploymentRate": 19.13,
    "population.medianAge": 47.67,
    "population.migrationRate": -0.58,
    "population.urbanizationRate": 66.83,
  },
  GR_PEL: {
    "economic.costOfLiving": 80,
    "economic.gdpGrowth": 1.48,
    "economic.medianIncome": 4088571,
    "economic.povertyRate": 21.9,
    "economic.unemploymentRate": 19.63,
    "population.medianAge": 46.67,
    "population.migrationRate": -0.38,
    "population.urbanizationRate": 69.83,
  },
  GR_ISL: {
    "economic.costOfLiving": 88,
    "economic.gdpGrowth": 2.08,
    "economic.medianIncome": 4997143,
    "economic.povertyRate": 15.9,
    "economic.unemploymentRate": 16.13,
    "population.medianAge": 45.67,
    "population.migrationRate": 0.82,
    "population.urbanizationRate": 75.83,
  },
};

export const grMetricPresets2019: MetricPresetBundle = buildMetricPreset(
  "GR",
  REGION_IDS,
  NATIONAL_2019,
  TILTS_2019,
  2019
);

export default grMetricPresets2019;
