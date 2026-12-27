import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";

/**
 * France region initial metrics (2027-default) — continuity calibration.
 *
 * Projected from the 1979-authored regional shape onto a modern French
 * baseline anchored to IMF WEO October 2026 national figures (2027 population
 * 69.27m, nominal GDP EUR 3.146T, 0.7% real growth, 2.2% inflation, debt 120.4%
 * of GDP). Values are gameplay estimates in EUR, not INSEE 2027 observations.
 * IDF concentrates finance/services and living costs; ARA/EST carry industry;
 * NOR carries the old industrial belt; OUE/SOU/CEN are older and more rural.
 */
function mv(value: number, trend?: number) {
  return trend !== undefined ? { value, trend } : { value };
}

const BASELINE: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(7.3),
    medianIncome: mv(27_000), // annual household EUR
    gdpGrowth: mv(0.7),
    povertyRate: mv(14.4),
    costOfLiving: mv(100),
    smallBusinessFormation: mv(4),
    laborParticipation: mv(65),
    matchingFriction: mv(6),
    tradeBalance: mv(-2),
    productivityGrowth: mv(1.0),
    rdIntensity: mv(2.2),
    exportDependency: mv(33),
    manufacturingCompetitiveness: mv(62),
  },
  education: {
    highSchoolGradRate: mv(86),
    testPerformance: mv(86),
    educationSpending: mv(9_500),
    literacyRate: mv(99),
    workforceSkill: mv(72),
    apprenticeshipRate: mv(5),
  },
  healthcare: {
    uninsuredRate: mv(2),
    affordabilityIndex: mv(72),
    physicianRate: mv(3.5),
    lifeExpectancy: mv(82.5),
    preventableMortality: mv(220),
    publicHealthPreparedness: mv(68),
  },
  infrastructure: {
    roadCondition: mv(78),
    broadbandAccess: mv(90),
    publicTransit: mv(74),
    waterQuality: mv(84),
    powerGridReliability: mv(99.4),
    infrastructureInvestmentGap: mv(24),
  },
  publicSafety: {
    crimeRate: mv(3_500),
    violentCrimeRate: mv(120),
    policePerCapita: mv(4.0),
    incarcerationRate: mv(95),
    recidivismRate: mv(35),
    publicSafetyConfidence: mv(54),
  },
  environment: {
    airQuality: mv(38),
    renewableEnergy: mv(24),
    carbonEmissions: mv(4.5),
    recyclingRate: mv(45),
    climateResilience: mv(58),
    protectedLand: mv(14),
  },
  social: {
    socialMobility: mv(50),
    incomeInequality: mv(38),
    homelessnessRate: mv(4),
    foodInsecurity: mv(6),
    civicParticipation: mv(60),
    socialCohesion: mv(56),
    housingSupplyGrowth: mv(1.6),
  },
  governance: {
    governmentTransparency: mv(52),
    budgetBalance: mv(-5.2),
    debtToGdp: mv(120.4),
    corruptionIndex: mv(32),
    voterTurnout: mv(66),
    publicTrust: mv(44),
    coDeterminationQuality: mv(54),
  },
  population: {
    populationGrowth: mv(0.2),
    urbanizationRate: mv(74),
    medianAge: mv(43),
    migrationRate: mv(0.3),
  },
  mediaInformation: {
    mediaPolarization: mv(56),
    disinformationRisk: mv(28),
    pressFreedom: mv(70),
    socialMediaSentiment: mv(0),
    newsTrust: mv(42),
  },
};

type Override = Partial<{
  unemploymentRate: number;
  medianIncome: number;
  povertyRate: number;
  costOfLiving: number;
  lifeExpectancy: number;
  urbanizationRate: number;
  medianAge: number;
}>;

const OVERRIDES: Record<string, Override> = {
  FR_IDF: {
    medianIncome: 36_000,
    costOfLiving: 122,
    povertyRate: 15.5,
    unemploymentRate: 6.5,
    urbanizationRate: 95,
    medianAge: 41,
  },
  FR_NOR: {
    medianIncome: 24_000,
    costOfLiving: 93,
    povertyRate: 18,
    unemploymentRate: 9.2,
    urbanizationRate: 74,
    medianAge: 42,
  },
  FR_EST: {
    medianIncome: 26_000,
    costOfLiving: 97,
    povertyRate: 14,
    unemploymentRate: 7.8,
    urbanizationRate: 70,
    medianAge: 43,
  },
  FR_OUE: {
    medianIncome: 25_000,
    costOfLiving: 94,
    povertyRate: 13,
    unemploymentRate: 7.0,
    urbanizationRate: 64,
    medianAge: 45,
  },
  FR_SOU: {
    medianIncome: 25_500,
    costOfLiving: 95,
    povertyRate: 14,
    unemploymentRate: 8.0,
    urbanizationRate: 66,
    medianAge: 45,
  },
  FR_ARA: {
    medianIncome: 29_000,
    costOfLiving: 101,
    povertyRate: 13,
    unemploymentRate: 7.0,
    urbanizationRate: 75,
    medianAge: 42,
  },
  FR_MED: {
    medianIncome: 25_000,
    costOfLiving: 103,
    povertyRate: 17,
    unemploymentRate: 9.0,
    urbanizationRate: 78,
    medianAge: 44,
  },
  FR_CEN: {
    medianIncome: 25_000,
    costOfLiving: 93,
    povertyRate: 13,
    unemploymentRate: 7.2,
    urbanizationRate: 60,
    medianAge: 45,
  },
};

function buildMetrics(regionId: string): StateMetrics {
  const o = OVERRIDES[regionId] ?? {};
  return withUniformMetricSet({
    _id: regionId,
    countryId: "FR",
    economic: {
      ...BASELINE.economic,
      ...(o.unemploymentRate !== undefined && { unemploymentRate: mv(o.unemploymentRate) }),
      ...(o.medianIncome !== undefined && { medianIncome: mv(o.medianIncome) }),
      ...(o.povertyRate !== undefined && { povertyRate: mv(o.povertyRate) }),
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
}

export const frStateMetrics2027: StateMetrics[] = Object.keys(OVERRIDES).map(buildMetrics);
export default frStateMetrics2027;
