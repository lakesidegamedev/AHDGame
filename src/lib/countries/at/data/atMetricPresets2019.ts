import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildMetricPreset } from "@/lib/seeds/shared/modernMetricPreset";

/**
 * AT 2019-default metric-preset overlay (continuity calibration).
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
    costOfLiving: mv(100.8),
    economicFreedom: mv(47),
    exportDependency: mv(53),
    foodSecurity: mv(55),
    gdpGrowth: mv(1.6),
    laborParticipation: mv(68),
    manufacturingCompetitiveness: mv(78),
    matchingFriction: mv(6),
    medianIncome: mv(399000),
    povertyRate: mv(13.3),
    productivityGrowth: mv(1.2),
    propertyValueIndex: mv(100),
    rdIntensity: mv(3.2),
    regulatoryBurden: mv(50),
    ruralRevitalization: mv(53.5),
    smallBusinessFormation: mv(6),
    tradeBalance: mv(0),
    tradeGrowth: mv(2.86),
    unemploymentRate: mv(4.5),
    wageGrowth: mv(2.04),
  },
  education: {
    academicPressure: mv(50),
    apprenticeshipRate: mv(5),
    educationSpending: mv(12200),
    gcseAttainment: mv(61.75),
    highSchoolGradRate: mv(86),
    literacyRate: mv(99),
    testPerformance: mv(95),
    universityEnrollment: mv(55),
    workforceSkill: mv(70),
  },
  environment: {
    airQuality: mv(50),
    carbonEmissions: mv(7),
    climateResilience: mv(60),
    energyTransitionProgress: mv(70),
    floodRisk: mv(10.8),
    naturalDisasterPreparedness: mv(60),
    nuclearSafety: mv(65),
    protectedLand: mv(15),
    recyclingRate: mv(60),
    renewableEnergy: mv(33),
  },
  governance: {
    borderSecurity: mv(55),
    budgetBalance: mv(0.7),
    civilLiberties: mv(61.46),
    coDeterminationQuality: mv(50),
    corruptionIndex: mv(22),
    debtToGdp: mv(70.6),
    devolutionSatisfaction: mv(58),
    governmentTransparency: mv(68),
    militaryReadiness: mv(50),
    nationalPride: mv(48.8),
    publicTrust: mv(58),
    roboticsAdoption: mv(78),
    voterTurnout: mv(75.6),
  },
  healthcare: {
    affordabilityIndex: mv(72),
    elderCareQuality: mv(62.6),
    lifeExpectancy: mv(81.9),
    mentalHealthAccess: mv(50),
    nhsWaitingTime: mv(18),
    physicianRate: mv(4.8),
    preventableMortality: mv(220),
    publicHealthPreparedness: mv(68),
    socialCareQuality: mv(55),
    uninsuredRate: mv(1),
  },
  infrastructure: {
    broadbandAccess: mv(85),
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
    mediaPolarization: mv(42),
    newsTrust: mv(45),
    pressFreedom: mv(78),
    socialMediaSentiment: mv(0),
    stateMediaControl: mv(19.8),
  },
  population: {
    birthRate: mv(43),
    demographicDecline: mv(48.4),
    medianAge: mv(43.7),
    migrationRate: mv(5),
    populationGrowth: mv(0.7),
    urbanizationRate: mv(58),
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
    childPoverty: mv(17.25),
    civicParticipation: mv(55),
    foodInsecurity: mv(6),
    foreignWorkerIntegration: mv(57.5),
    genderEquality: mv(68),
    homelessnessRate: mv(2),
    housingAffordability: mv(31.8),
    housingSupplyGrowth: mv(2),
    incomeInequality: mv(30),
    roughSleeping: mv(0.4),
    socialCohesion: mv(55),
    socialMobility: mv(58),
    workLifeBalance: mv(71.8),
  },
};

const REGION_IDS = ["AT_VIE", "AT_NOE", "AT_OOE", "AT_STK", "AT_TYR"] as const;

const TILTS_2019: Record<string, Record<string, number>> = {
  AT_VIE: {
    "economic.costOfLiving": 112,
    "economic.gdpGrowth": 1.54,
    "economic.medianIncome": 460385,
    "economic.povertyRate": 16.1,
    "economic.unemploymentRate": 5.74,
    "education.educationSpending": 13000,
    "population.medianAge": 41.1,
    "population.migrationRate": 7.38,
    "population.urbanizationRate": 86.4,
  },
  AT_NOE: {
    "economic.costOfLiving": 97,
    "economic.gdpGrowth": 1.54,
    "economic.medianIncome": 383654,
    "economic.povertyRate": 13.1,
    "economic.unemploymentRate": 4.54,
    "education.educationSpending": 12000,
    "population.medianAge": 45.1,
    "population.migrationRate": 4.38,
    "population.urbanizationRate": 50.4,
  },
  AT_OOE: {
    "economic.costOfLiving": 98,
    "economic.medianIncome": 394615,
    "economic.povertyRate": 12.1,
    "economic.unemploymentRate": 3.94,
    "education.educationSpending": 12000,
    "population.medianAge": 44.1,
    "population.migrationRate": 4.58,
    "population.urbanizationRate": 54.4,
  },
  AT_STK: {
    "economic.costOfLiving": 96,
    "economic.gdpGrowth": 1.44,
    "economic.medianIncome": 372692,
    "economic.povertyRate": 14.1,
    "economic.unemploymentRate": 4.74,
    "education.educationSpending": 12000,
    "population.medianAge": 45.1,
    "population.migrationRate": 3.88,
    "population.urbanizationRate": 50.4,
  },
  AT_TYR: {
    "economic.costOfLiving": 101,
    "economic.gdpGrowth": 1.84,
    "economic.medianIncome": 383654,
    "economic.povertyRate": 11.1,
    "economic.unemploymentRate": 3.54,
    "education.educationSpending": 12000,
    "population.medianAge": 43.1,
    "population.migrationRate": 4.78,
    "population.urbanizationRate": 48.4,
  },
};

export const atMetricPresets2019: MetricPresetBundle = buildMetricPreset(
  "AT",
  REGION_IDS,
  NATIONAL_2019,
  TILTS_2019,
  2019
);

export default atMetricPresets2019;
