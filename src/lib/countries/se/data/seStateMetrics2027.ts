import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * Sweden region initial metrics (2027-default) — continuity calibration.
 *
 * Anchored to SCB/IMF 2026-27 structure: a high-income Nordic service and
 * export economy, universal welfare state, 35.5% debt/GDP, 1.9% inflation
 * and an ageing, highly urbanised population. Values are gameplay estimates
 * in 2027 kronor, not official 2027 observations.
 */
const BASELINE: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(8.2),
    medianIncome: mv(590_000),
    gdpGrowth: mv(2.2),
    povertyRate: mv(12),
    costOfLiving: mv(100),
    smallBusinessFormation: mv(4.5),
    laborParticipation: mv(74),
    matchingFriction: mv(5),
    tradeBalance: mv(2.5),
    productivityGrowth: mv(1.8),
    rdIntensity: mv(3.6),
    exportDependency: mv(45),
    manufacturingCompetitiveness: mv(84),
  },
  education: {
    highSchoolGradRate: mv(88),
    testPerformance: mv(92),
    educationSpending: mv(135_000),
    literacyRate: mv(99),
    workforceSkill: mv(78),
    apprenticeshipRate: mv(4),
  },
  healthcare: {
    uninsuredRate: mv(0),
    affordabilityIndex: mv(82),
    physicianRate: mv(4.3),
    lifeExpectancy: mv(83.4),
    preventableMortality: mv(160),
    publicHealthPreparedness: mv(76),
  },
  infrastructure: {
    roadCondition: mv(80),
    broadbandAccess: mv(96),
    publicTransit: mv(78),
    waterQuality: mv(92),
    powerGridReliability: mv(99.5),
    infrastructureInvestmentGap: mv(22),
  },
  publicSafety: {
    crimeRate: mv(6_800),
    violentCrimeRate: mv(110),
    policePerCapita: mv(2.7),
    incarcerationRate: mv(60),
    recidivismRate: mv(32),
    publicSafetyConfidence: mv(62),
  },
  environment: {
    airQuality: mv(18),
    renewableEnergy: mv(64),
    carbonEmissions: mv(3.6),
    recyclingRate: mv(48),
    climateResilience: mv(74),
    protectedLand: mv(15),
  },
  social: {
    socialMobility: mv(72),
    incomeInequality: mv(27),
    homelessnessRate: mv(3),
    foodInsecurity: mv(4),
    civicParticipation: mv(76),
    socialCohesion: mv(70),
    housingSupplyGrowth: mv(1.8),
  },
  governance: {
    governmentTransparency: mv(82),
    budgetBalance: mv(-2.0),
    debtToGdp: mv(35.5),
    corruptionIndex: mv(12),
    voterTurnout: mv(87),
    publicTrust: mv(68),
    coDeterminationQuality: mv(82),
  },
  population: {
    populationGrowth: mv(0.5),
    urbanizationRate: mv(74),
    medianAge: mv(41),
    migrationRate: mv(0.6),
  },
  mediaInformation: {
    mediaPolarization: mv(32),
    disinformationRisk: mv(16),
    pressFreedom: mv(88),
    socialMediaSentiment: mv(0),
    newsTrust: mv(64),
  },
};

type Override = Partial<{
  medianIncome: number;
  costOfLiving: number;
  urbanizationRate: number;
  unemploymentRate: number;
  medianAge: number;
  lifeExpectancy: number;
}>;

const OVERRIDES: Record<string, Override> = {
  SE_STH: {
    medianIncome: 720_000,
    costOfLiving: 116,
    urbanizationRate: 90,
    unemploymentRate: 7.4,
    medianAge: 40,
    lifeExpectancy: 83.8,
  },
  SE_GOT: {
    medianIncome: 640_000,
    costOfLiving: 105,
    urbanizationRate: 82,
    unemploymentRate: 8.0,
  },
  SE_SKA: {
    medianIncome: 590_000,
    costOfLiving: 100,
    urbanizationRate: 72,
    unemploymentRate: 8.8,
  },
  SE_EAS: {
    medianIncome: 585_000,
    costOfLiving: 99,
    urbanizationRate: 70,
    unemploymentRate: 8.6,
  },
  SE_SML: {
    medianIncome: 560_000,
    costOfLiving: 95,
    urbanizationRate: 62,
    medianAge: 43,
    unemploymentRate: 8.6,
  },
  SE_VML: {
    medianIncome: 575_000,
    costOfLiving: 96,
    urbanizationRate: 68,
    medianAge: 43,
    unemploymentRate: 9.2,
  },
  SE_NOR: {
    medianIncome: 570_000,
    costOfLiving: 97,
    urbanizationRate: 58,
    medianAge: 44,
    lifeExpectancy: 82.6,
    unemploymentRate: 9.5,
  },
  SE_UPP: {
    medianIncome: 600_000,
    costOfLiving: 101,
    urbanizationRate: 66,
    medianAge: 42,
    unemploymentRate: 8.4,
  },
};

export const seStateMetrics2027: StateMetrics[] = Object.keys(OVERRIDES).map((regionId) => {
  const o = OVERRIDES[regionId]!;
  return withUniformMetricSet({
    _id: regionId,
    countryId: "SE",
    economic: {
      ...BASELINE.economic,
      ...(o.unemploymentRate !== undefined && { unemploymentRate: mv(o.unemploymentRate) }),
      ...(o.medianIncome !== undefined && { medianIncome: mv(o.medianIncome) }),
      ...(o.costOfLiving !== undefined && { costOfLiving: mv(o.costOfLiving) }),
    },
    education: { ...BASELINE.education },
    healthcare: {
      ...BASELINE.healthcare,
      ...(o.lifeExpectancy !== undefined && { lifeExpectancy: mv(o.lifeExpectancy) }),
    },
    infrastructure: { ...BASELINE.infrastructure },
    publicSafety: { ...BASELINE.publicSafety },
    environment: { ...BASELINE.environment },
    social: { ...BASELINE.social },
    governance: { ...BASELINE.governance },
    population: {
      ...BASELINE.population,
      ...(o.urbanizationRate !== undefined && { urbanizationRate: mv(o.urbanizationRate) }),
      ...(o.medianAge !== undefined && { medianAge: mv(o.medianAge) }),
    },
    mediaInformation: { ...BASELINE.mediaInformation },
    lastUpdated: new Date(),
  });
});

export default seStateMetrics2027;
