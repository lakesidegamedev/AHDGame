import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";

/**
 * Brazil macro-region initial metrics for the 2027-default preset.
 *
 * CONTINUITY CALIBRATION projected from the 2019/2023 IBGE-IPEA baseline onto
 * the IMF WEO October 2026 2027 anchors (2.5% real growth, 4.1% inflation,
 * 99.3% gross debt, 214.8m people). Gameplay estimates in BRL, not a published
 * 2027 household survey.
 */
function mv(value: number, trend?: number) {
  return trend !== undefined ? { value, trend } : { value };
}

const BASELINE: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(7.8),
    medianIncome: mv(32_000), // annual household BRL
    gdpGrowth: mv(2.0),
    povertyRate: mv(28.5),
    costOfLiving: mv(100),
    smallBusinessFormation: mv(5.5),
    laborParticipation: mv(64),
    matchingFriction: mv(4.5),
    tradeBalance: mv(1.0),
    productivityGrowth: mv(1.0),
    rdIntensity: mv(1.3),
    exportDependency: mv(32),
    manufacturingCompetitiveness: mv(46),
  },
  education: {
    highSchoolGradRate: mv(68),
    testPerformance: mv(70),
    educationSpending: mv(4_400),
    literacyRate: mv(95),
    workforceSkill: mv(60),
    apprenticeshipRate: mv(2.2),
  },
  healthcare: {
    uninsuredRate: mv(4),
    affordabilityIndex: mv(54),
    physicianRate: mv(2.5),
    lifeExpectancy: mv(75.5),
    preventableMortality: mv(175),
    publicHealthPreparedness: mv(60),
  },
  infrastructure: {
    roadCondition: mv(50),
    broadbandAccess: mv(82),
    publicTransit: mv(44),
    waterQuality: mv(74),
    powerGridReliability: mv(98.6),
    infrastructureInvestmentGap: mv(43),
  },
  publicSafety: {
    crimeRate: mv(26_000),
    violentCrimeRate: mv(1_900),
    policePerCapita: mv(2.9),
    incarcerationRate: mv(380),
    recidivismRate: mv(50),
    publicSafetyConfidence: mv(34),
  },
  environment: {
    airQuality: mv(62),
    renewableEnergy: mv(84),
    carbonEmissions: mv(2.3),
    recyclingRate: mv(20),
    climateResilience: mv(54),
    protectedLand: mv(28),
  },
  social: {
    socialMobility: mv(40),
    incomeInequality: mv(50),
    homelessnessRate: mv(13),
    foodInsecurity: mv(20),
    civicParticipation: mv(72),
    socialCohesion: mv(46),
    housingSupplyGrowth: mv(1.8),
  },
  governance: {
    governmentTransparency: mv(43),
    budgetBalance: mv(-7.6),
    debtToGdp: mv(99.3),
    corruptionIndex: mv(61),
    voterTurnout: mv(79),
    publicTrust: mv(29),
    coDeterminationQuality: mv(30),
  },
  population: {
    populationGrowth: mv(0.6),
    urbanizationRate: mv(87),
    medianAge: mv(35),
    migrationRate: mv(0.2),
  },
  mediaInformation: {
    mediaPolarization: mv(74),
    disinformationRisk: mv(66),
    pressFreedom: mv(56),
    socialMediaSentiment: mv(0),
    newsTrust: mv(32),
  },
};

type Override = Partial<{
  unemploymentRate: number;
  medianIncome: number;
  gdpGrowth: number;
  povertyRate: number;
  costOfLiving: number;
  lifeExpectancy: number;
  urbanizationRate: number;
  medianAge: number;
  violence: number;
}>;

const OVERRIDES: Record<string, Override> = {
  NORTE: {
    unemploymentRate: 9.0,
    medianIncome: 26_000,
    gdpGrowth: 2.4,
    povertyRate: 38.0,
    costOfLiving: 96,
    lifeExpectancy: 74.0,
    urbanizationRate: 76,
    medianAge: 32,
    violence: 2_200,
  },
  NORDESTE: {
    unemploymentRate: 10.5,
    medianIncome: 24_000,
    gdpGrowth: 2.2,
    povertyRate: 42.0,
    costOfLiving: 92,
    lifeExpectancy: 73.5,
    urbanizationRate: 77,
    medianAge: 33,
    violence: 2_400,
  },
  CENTRO_OESTE: {
    unemploymentRate: 6.2,
    medianIncome: 36_000,
    gdpGrowth: 3.0,
    povertyRate: 21.0,
    costOfLiving: 104,
    lifeExpectancy: 76.0,
    urbanizationRate: 92,
    medianAge: 34,
    violence: 1_500,
  },
  SUDESTE: {
    unemploymentRate: 7.2,
    medianIncome: 38_000,
    gdpGrowth: 2.0,
    povertyRate: 22.5,
    costOfLiving: 115,
    lifeExpectancy: 76.5,
    urbanizationRate: 94,
    medianAge: 36,
    violence: 1_400,
  },
  SUL: {
    unemploymentRate: 5.6,
    medianIncome: 36_000,
    gdpGrowth: 2.2,
    povertyRate: 15.0,
    costOfLiving: 108,
    lifeExpectancy: 77.5,
    urbanizationRate: 89,
    medianAge: 37,
    violence: 1_200,
  },
};

function buildMetrics(regionId: string): StateMetrics {
  const o = OVERRIDES[regionId] ?? {};
  return withUniformMetricSet({
    _id: regionId,
    countryId: "BR",
    economic: {
      ...BASELINE.economic,
      ...(o.unemploymentRate !== undefined && { unemploymentRate: mv(o.unemploymentRate) }),
      ...(o.medianIncome !== undefined && { medianIncome: mv(o.medianIncome) }),
      ...(o.gdpGrowth !== undefined && { gdpGrowth: mv(o.gdpGrowth) }),
      ...(o.povertyRate !== undefined && { povertyRate: mv(o.povertyRate) }),
      ...(o.costOfLiving !== undefined && { costOfLiving: mv(o.costOfLiving) }),
    },
    education: { ...BASELINE.education },
    healthcare: {
      ...BASELINE.healthcare,
      ...(o.lifeExpectancy !== undefined && { lifeExpectancy: mv(o.lifeExpectancy) }),
    },
    infrastructure: { ...BASELINE.infrastructure },
    publicSafety: {
      ...BASELINE.publicSafety,
      ...(o.violence !== undefined && { violentCrimeRate: mv(o.violence) }),
    },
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

export const brStateMetrics2027: StateMetrics[] = Object.keys(OVERRIDES).map(buildMetrics);
export default brStateMetrics2027;
