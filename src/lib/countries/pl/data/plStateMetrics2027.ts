import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { plRegions2027 } from "./plRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * Poland region initial metrics for the 2027-default preset.
 *
 * Continuity calibration anchored to GUS 2024 regional accounts and EU
 * structural indicators: Warsaw's high-income services and university economy,
 * the Silesian/Lodz industrial belt, and the lower-income rural East. Values
 * are gameplay estimates in 2027 zloty, not official 2027 observations.
 */
type RegionalShade = {
  medianIncome: number;
  unemployment: number;
  poverty: number;
  costOfLiving: number;
  rd: number;
  university: number;
  lifeExp: number;
  urban: number;
  wageGrowth: number;
  trust: number;
  turnout: number;
};

const REGION_SHADE: Record<string, RegionalShade> = {
  PL_MAZ: {
    medianIncome: 118_000,
    unemployment: 4.2,
    poverty: 10,
    costOfLiving: 118,
    rd: 2.8,
    university: 42,
    lifeExp: 79.4,
    urban: 76,
    wageGrowth: 4.4,
    trust: 54,
    turnout: 78,
  },
  PL_LOD: {
    medianIncome: 86_000,
    unemployment: 5.8,
    poverty: 15,
    costOfLiving: 98,
    rd: 1.2,
    university: 26,
    lifeExp: 77.8,
    urban: 63,
    wageGrowth: 3.7,
    trust: 43,
    turnout: 74,
  },
  PL_MAL: {
    medianIncome: 94_000,
    unemployment: 4.8,
    poverty: 13,
    costOfLiving: 104,
    rd: 2.0,
    university: 34,
    lifeExp: 79.0,
    urban: 64,
    wageGrowth: 4.0,
    trust: 48,
    turnout: 76,
  },
  PL_SLK: {
    medianIncome: 92_000,
    unemployment: 5.4,
    poverty: 14,
    costOfLiving: 100,
    rd: 1.5,
    university: 26,
    lifeExp: 77.6,
    urban: 74,
    wageGrowth: 3.6,
    trust: 45,
    turnout: 73,
  },
  PL_DSL: {
    medianIncome: 96_000,
    unemployment: 4.9,
    poverty: 13,
    costOfLiving: 102,
    rd: 1.7,
    university: 31,
    lifeExp: 78.4,
    urban: 67,
    wageGrowth: 4.0,
    trust: 49,
    turnout: 75,
  },
  PL_WLK: {
    medianIncome: 88_000,
    unemployment: 5.2,
    poverty: 14,
    costOfLiving: 96,
    rd: 1.3,
    university: 27,
    lifeExp: 78.2,
    urban: 58,
    wageGrowth: 3.8,
    trust: 47,
    turnout: 75,
  },
  PL_POM: {
    medianIncome: 87_000,
    unemployment: 5.5,
    poverty: 15,
    costOfLiving: 97,
    rd: 1.2,
    university: 27,
    lifeExp: 78.0,
    urban: 65,
    wageGrowth: 3.7,
    trust: 46,
    turnout: 74,
  },
  PL_EAS: {
    medianIncome: 72_000,
    unemployment: 8.0,
    poverty: 21,
    costOfLiving: 86,
    rd: 0.8,
    university: 20,
    lifeExp: 77.4,
    urban: 48,
    wageGrowth: 3.4,
    trust: 38,
    turnout: 70,
  },
};

export const plStateMetrics2027: StateMetrics[] = plRegions2027.map((region) => {
  const id = String(region._id);
  const s = REGION_SHADE[id] ?? REGION_SHADE.PL_MAZ;
  return withUniformMetricSet({
    _id: id,
    countryId: "PL",
    economic: {
      unemploymentRate: mv(s.unemployment),
      medianIncome: mv(s.medianIncome),
      gdpGrowth: mv(3.0),
      povertyRate: mv(s.poverty),
      costOfLiving: mv(s.costOfLiving),
      smallBusinessFormation: mv(6.5),
      laborParticipation: mv(58),
      matchingFriction: mv(7),
      tradeBalance: mv(-1),
      productivityGrowth: mv(2.1),
      rdIntensity: mv(s.rd),
      exportDependency: mv(56),
      manufacturingCompetitiveness: mv(68),
    },
    education: {
      highSchoolGradRate: mv(82),
      testPerformance: mv(88),
      educationSpending: mv(11_500),
      literacyRate: mv(99),
      workforceSkill: mv(66),
      apprenticeshipRate: mv(6),
    },
    healthcare: {
      uninsuredRate: mv(3),
      affordabilityIndex: mv(61),
      physicianRate: mv(3.6),
      lifeExpectancy: mv(s.lifeExp),
      preventableMortality: mv(310),
      publicHealthPreparedness: mv(62),
    },
    infrastructure: {
      roadCondition: mv(72),
      broadbandAccess: mv(92),
      publicTransit: mv(65),
      waterQuality: mv(78),
      powerGridReliability: mv(99.2),
      infrastructureInvestmentGap: mv(28),
    },
    publicSafety: {
      crimeRate: mv(2_100),
      violentCrimeRate: mv(65),
      policePerCapita: mv(2.9),
      incarcerationRate: mv(175),
      recidivismRate: mv(38),
      publicSafetyConfidence: mv(58),
    },
    environment: {
      airQuality: mv(id === "PL_SLK" || id === "PL_MAZ" ? 48 : 60),
      renewableEnergy: mv(id === "PL_POM" ? 22 : 17),
      carbonEmissions: mv(7.8),
      recyclingRate: mv(38),
      climateResilience: mv(53),
      protectedLand: mv(13),
    },
    social: {
      socialMobility: mv(51),
      incomeInequality: mv(44),
      homelessnessRate: mv(2),
      foodInsecurity: mv(6),
      civicParticipation: mv(54),
      socialCohesion: mv(57),
      housingSupplyGrowth: mv(2.4),
    },
    governance: {
      governmentTransparency: mv(54),
      budgetBalance: mv(-5.5),
      debtToGdp: mv(55),
      corruptionIndex: mv(55),
      voterTurnout: mv(s.turnout),
      publicTrust: mv(s.trust),
      coDeterminationQuality: mv(42),
    },
    population: {
      populationGrowth: mv(id === "PL_MAZ" || id === "PL_DSL" ? 0.2 : -0.4),
      urbanizationRate: mv(s.urban),
      medianAge: mv(id === "PL_EAS" ? 44 : 42),
      migrationRate: mv(id === "PL_MAZ" ? 0.6 : id === "PL_EAS" ? -0.5 : 0.1),
    },
    mediaInformation: {
      mediaPolarization: mv(64),
      disinformationRisk: mv(46),
      pressFreedom: mv(58),
      socialMediaSentiment: mv(0),
      newsTrust: mv(42),
    },
  } as StateMetrics);
});

export default plStateMetrics2027;
