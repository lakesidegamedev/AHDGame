import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";

/**
 * Russian Federation region initial metrics — latest available pre-2027
 * fallback. These are authored gameplay estimates, not observed 2027
 * values. National gameplay anchors: Rosstat 2024 real GDP growth 4.3%,
 * 2024 average unemployment about 2.5%, and a shrinking population
 * (natural decrease only partly offset by migration). Moscow concentrates
 * services, finance and FDI; the Urals and West Siberia carry oil, gas and
 * heavy industry; the North Caucasus is younger and poorer; the Far East
 * and European North carry remoteness costs.
 * https://wabx.net/2025/04/11/russia-raises-2024-gdp-growth-figure-to-4-3/
 * `medianIncome` is annual household rubles, a rounded gameplay estimate.
 */
function mv(value: number, trend?: number) {
  return trend !== undefined ? { value, trend } : { value };
}

const BASELINE: Omit<StateMetrics, "_id" | "lastUpdated"> = {
  economic: {
    unemploymentRate: mv(2.6),
    medianIncome: mv(1_200_000), // annual household rubles, rounded estimate
    gdpGrowth: mv(1.1), // aligned with RU_NATIONAL_BUDGET_2027
    povertyRate: mv(9),
    costOfLiving: mv(100),
    smallBusinessFormation: mv(4),
    laborParticipation: mv(63),
    matchingFriction: mv(6),
    tradeBalance: mv(8), // hydrocarbon surplus under sanctions rerouting
    productivityGrowth: mv(1.2),
    rdIntensity: mv(1.0),
    exportDependency: mv(28), // oil and gas export engine
    manufacturingCompetitiveness: mv(52),
  },
  education: {
    highSchoolGradRate: mv(90),
    testPerformance: mv(82),
    educationSpending: mv(65_000),
    literacyRate: mv(99),
    workforceSkill: mv(64),
    apprenticeshipRate: mv(6),
  },
  healthcare: {
    uninsuredRate: mv(4), // mandatory insurance with access gaps
    affordabilityIndex: mv(55),
    physicianRate: mv(4.0),
    lifeExpectancy: mv(73), // rounded estimate near the 2024 level
    preventableMortality: mv(420),
    publicHealthPreparedness: mv(55),
  },
  infrastructure: {
    roadCondition: mv(58),
    broadbandAccess: mv(88),
    publicTransit: mv(68), // strong metro systems in the capitals
    waterQuality: mv(68),
    powerGridReliability: mv(99),
    infrastructureInvestmentGap: mv(30),
  },
  publicSafety: {
    crimeRate: mv(1_800),
    violentCrimeRate: mv(120),
    policePerCapita: mv(4.5),
    incarcerationRate: mv(300),
    recidivismRate: mv(45),
    publicSafetyConfidence: mv(52),
  },
  environment: {
    airQuality: mv(45), // industrial-city pollution
    renewableEnergy: mv(17), // mostly hydro
    carbonEmissions: mv(11),
    recyclingRate: mv(12),
    climateResilience: mv(48),
    protectedLand: mv(10), // Siberian zapovednik system
  },
  social: {
    socialMobility: mv(48),
    incomeInequality: mv(48),
    homelessnessRate: mv(3),
    foodInsecurity: mv(7),
    civicParticipation: mv(42),
    socialCohesion: mv(56),
    housingSupplyGrowth: mv(2.0),
  },
  governance: {
    governmentTransparency: mv(28),
    budgetBalance: mv(-2.3), // aligned with RU_NATIONAL_BUDGET_2027
    debtToGdp: mv(23.5), // aligned with RU_NATIONAL_BUDGET_2027
    corruptionIndex: mv(62),
    voterTurnout: mv(68), // authored baseline; 2021 Duma is the political roster anchor
    publicTrust: mv(46),
    coDeterminationQuality: mv(34),
  },
  population: {
    populationGrowth: mv(-0.4), // natural decrease, partly offset by migration
    urbanizationRate: mv(74),
    medianAge: mv(40),
    migrationRate: mv(0.6),
  },
  mediaInformation: {
    mediaPolarization: mv(62),
    disinformationRisk: mv(48),
    pressFreedom: mv(30), // state-dominated broadcast landscape
    socialMediaSentiment: mv(0),
    newsTrust: mv(40),
  },
};

type Override = Partial<{
  unemploymentRate: number;
  medianIncome: number;
  gdpGrowth: number;
  povertyRate: number;
  costOfLiving: number;
  rdIntensity: number;
  exportDependency: number;
  manufacturingCompetitiveness: number;
  roadCondition: number;
  broadbandAccess: number;
  publicTransit: number;
  renewableEnergy: number;
  airQuality: number;
  lifeExpectancy: number;
  literacyRate: number;
  urbanizationRate: number;
  violentCrimeRate: number;
  medianAge: number;
  populationGrowth: number;
  migrationRate: number;
}>;

const OVERRIDES: Record<string, Override> = {
  CEN: {
    unemploymentRate: 1.6,
    medianIncome: 1_700_000,
    gdpGrowth: 1.8,
    costOfLiving: 125,
    povertyRate: 6,
    rdIntensity: 1.9,
    exportDependency: 22,
    manufacturingCompetitiveness: 60,
    roadCondition: 70,
    broadbandAccess: 95,
    publicTransit: 84,
    airQuality: 42,
    lifeExpectancy: 74,
    literacyRate: 99,
    urbanizationRate: 88,
    medianAge: 41,
    populationGrowth: 0.2,
    migrationRate: 3.2,
    violentCrimeRate: 150,
  }, // Moscow services, finance and FDI hub
  NWR: {
    unemploymentRate: 1.9,
    medianIncome: 1_400_000,
    gdpGrowth: 1.4,
    costOfLiving: 115,
    povertyRate: 7,
    rdIntensity: 1.6,
    exportDependency: 26,
    manufacturingCompetitiveness: 58,
    roadCondition: 66,
    broadbandAccess: 93,
    publicTransit: 78,
    airQuality: 48,
    lifeExpectancy: 74,
    literacyRate: 99,
    urbanizationRate: 86,
    medianAge: 41,
    populationGrowth: 0.0,
    migrationRate: 2.1,
  }, // St Petersburg port and industry
  NOR: {
    unemploymentRate: 3.2,
    medianIncome: 1_300_000,
    gdpGrowth: 0.6,
    costOfLiving: 118,
    povertyRate: 10,
    rdIntensity: 0.6,
    exportDependency: 40,
    manufacturingCompetitiveness: 44,
    roadCondition: 46,
    broadbandAccess: 82,
    publicTransit: 52,
    renewableEnergy: 20,
    airQuality: 62,
    lifeExpectancy: 71,
    literacyRate: 99,
    urbanizationRate: 76,
    medianAge: 42,
    populationGrowth: -0.9,
    migrationRate: -1.2,
  }, // Arctic extraction, remoteness costs
  CBE: {
    unemploymentRate: 2.8,
    medianIncome: 1_000_000,
    gdpGrowth: 0.9,
    costOfLiving: 92,
    povertyRate: 10,
    rdIntensity: 0.7,
    exportDependency: 20,
    manufacturingCompetitiveness: 50,
    roadCondition: 60,
    broadbandAccess: 85,
    airQuality: 54,
    lifeExpectancy: 73,
    literacyRate: 99,
    urbanizationRate: 62,
    medianAge: 43,
    populationGrowth: -0.7,
    migrationRate: -0.3,
  }, // black-earth agriculture and steel
  VOL: {
    unemploymentRate: 2.2,
    medianIncome: 1_050_000,
    gdpGrowth: 1.5,
    costOfLiving: 94,
    povertyRate: 10,
    rdIntensity: 1.15,
    exportDependency: 28,
    manufacturingCompetitiveness: 62,
    roadCondition: 60,
    broadbandAccess: 87,
    publicTransit: 68,
    airQuality: 44,
    lifeExpectancy: 72,
    literacyRate: 99,
    urbanizationRate: 72,
    medianAge: 41,
    populationGrowth: -0.5,
    migrationRate: -0.2,
  }, // Volga auto, chemical and Tatar oil industry
  NCA: {
    unemploymentRate: 5.4,
    medianIncome: 850_000,
    gdpGrowth: 1.3,
    costOfLiving: 90,
    povertyRate: 14,
    rdIntensity: 0.45,
    exportDependency: 12,
    manufacturingCompetitiveness: 40,
    roadCondition: 56,
    broadbandAccess: 80,
    publicTransit: 48,
    renewableEnergy: 28,
    airQuality: 60,
    lifeExpectancy: 74, // Caucasus longevity belt
    literacyRate: 98,
    urbanizationRate: 55,
    medianAge: 34,
    populationGrowth: 0.3,
    migrationRate: -0.4,
  }, // younger, rural, tourism and agriculture
  URA: {
    unemploymentRate: 2.0,
    medianIncome: 1_250_000,
    gdpGrowth: 1.7,
    costOfLiving: 100,
    povertyRate: 8,
    rdIntensity: 1.1,
    exportDependency: 34,
    manufacturingCompetitiveness: 64,
    roadCondition: 58,
    broadbandAccess: 87,
    airQuality: 34,
    lifeExpectancy: 72,
    literacyRate: 99,
    urbanizationRate: 78,
    medianAge: 40,
    populationGrowth: -0.4,
    migrationRate: 0.1,
  }, // Urals heavy industry and metals
  WSB: {
    unemploymentRate: 2.4,
    medianIncome: 1_450_000,
    gdpGrowth: 0.8,
    costOfLiving: 108,
    povertyRate: 8,
    rdIntensity: 0.85,
    exportDependency: 52,
    manufacturingCompetitiveness: 48,
    roadCondition: 50,
    broadbandAccess: 84,
    airQuality: 42,
    lifeExpectancy: 72,
    literacyRate: 99,
    urbanizationRate: 74,
    medianAge: 39,
    populationGrowth: -0.3,
    migrationRate: 0.3,
  }, // oil and gas basin wages
  ESB: {
    unemploymentRate: 3.1,
    medianIncome: 1_200_000,
    gdpGrowth: 0.9,
    costOfLiving: 110,
    povertyRate: 11,
    rdIntensity: 0.7,
    exportDependency: 44,
    manufacturingCompetitiveness: 46,
    roadCondition: 44,
    broadbandAccess: 79,
    publicTransit: 50,
    renewableEnergy: 46,
    airQuality: 38,
    lifeExpectancy: 70,
    literacyRate: 99,
    urbanizationRate: 72,
    medianAge: 38,
    populationGrowth: -0.6,
    migrationRate: -0.9,
  }, // hydropower and mining, harsh climate
  FEA: {
    unemploymentRate: 3.0,
    medianIncome: 1_350_000,
    gdpGrowth: 1.4,
    costOfLiving: 122,
    povertyRate: 11,
    rdIntensity: 0.65,
    exportDependency: 46,
    manufacturingCompetitiveness: 45,
    roadCondition: 46,
    broadbandAccess: 81,
    publicTransit: 52,
    renewableEnergy: 26,
    airQuality: 58,
    lifeExpectancy: 70,
    literacyRate: 99,
    urbanizationRate: 78,
    medianAge: 38,
    populationGrowth: -0.5,
    migrationRate: -0.6,
  }, // northern wage coefficients, Pacific ports and fisheries
};

function buildMetrics(regionId: string): StateMetrics {
  const o = OVERRIDES[regionId] ?? {};
  return withUniformMetricSet({
    _id: regionId,
    countryId: "RU",
    economic: {
      ...BASELINE.economic,
      ...(o.unemploymentRate !== undefined && { unemploymentRate: mv(o.unemploymentRate) }),
      ...(o.medianIncome !== undefined && { medianIncome: mv(o.medianIncome) }),
      ...(o.gdpGrowth !== undefined && { gdpGrowth: mv(o.gdpGrowth) }),
      ...(o.povertyRate !== undefined && { povertyRate: mv(o.povertyRate) }),
      ...(o.costOfLiving !== undefined && { costOfLiving: mv(o.costOfLiving) }),
      ...(o.rdIntensity !== undefined && { rdIntensity: mv(o.rdIntensity) }),
      ...(o.exportDependency !== undefined && { exportDependency: mv(o.exportDependency) }),
      ...(o.manufacturingCompetitiveness !== undefined && {
        manufacturingCompetitiveness: mv(o.manufacturingCompetitiveness),
      }),
    },
    education: {
      ...BASELINE.education,
      ...(o.literacyRate !== undefined && { literacyRate: mv(o.literacyRate) }),
    },
    healthcare: {
      ...BASELINE.healthcare,
      ...(o.lifeExpectancy !== undefined && { lifeExpectancy: mv(o.lifeExpectancy) }),
    },
    infrastructure: {
      ...BASELINE.infrastructure,
      ...(o.roadCondition !== undefined && { roadCondition: mv(o.roadCondition) }),
      ...(o.broadbandAccess !== undefined && { broadbandAccess: mv(o.broadbandAccess) }),
      ...(o.publicTransit !== undefined && { publicTransit: mv(o.publicTransit) }),
    },
    publicSafety: {
      ...BASELINE.publicSafety,
      ...(o.violentCrimeRate !== undefined && { violentCrimeRate: mv(o.violentCrimeRate) }),
    },
    environment: {
      ...BASELINE.environment,
      ...(o.renewableEnergy !== undefined && { renewableEnergy: mv(o.renewableEnergy) }),
      ...(o.airQuality !== undefined && { airQuality: mv(o.airQuality) }),
    },
    social: { ...BASELINE.social },
    governance: { ...BASELINE.governance },
    population: {
      ...BASELINE.population,
      ...(o.urbanizationRate !== undefined && { urbanizationRate: mv(o.urbanizationRate) }),
      ...(o.medianAge !== undefined && { medianAge: mv(o.medianAge) }),
      ...(o.populationGrowth !== undefined && { populationGrowth: mv(o.populationGrowth) }),
      ...(o.migrationRate !== undefined && { migrationRate: mv(o.migrationRate) }),
    },
    mediaInformation: { ...BASELINE.mediaInformation },
    lastUpdated: new Date(),
  });
}

export const ruStateMetrics2027: StateMetrics[] = Object.keys(OVERRIDES).map(buildMetrics);
export default ruStateMetrics2027;
