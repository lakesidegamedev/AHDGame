import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { ukrRegions2027 } from "./ukrRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * 2027 wartime Ukraine regional metrics (continuity calibrations, not official
 * statistical observations). Reflects higher defense/infrastructure stress and
 * lower output in frontline regions (`UKR_DON`, `UKR_SOU`, parts of `UKR_DNI`)
 * with stronger resilience in Kyiv and Western Ukraine.
 */
const FRONT_STRESS: Record<
  string,
  {
    unemployment: number;
    growth: number;
    poverty: number;
    costOfLiving: number;
    powerGrid: number;
    infraGap: number;
    lifeExp: number;
    urban: number;
  }
> = {
  UKR_KYI: {
    unemployment: 11,
    growth: 3.8,
    poverty: 18,
    costOfLiving: 118,
    powerGrid: 86,
    infraGap: 36,
    lifeExp: 71,
    urban: 74,
  },
  UKR_WES: {
    unemployment: 10,
    growth: 4.1,
    poverty: 20,
    costOfLiving: 104,
    powerGrid: 90,
    infraGap: 30,
    lifeExp: 72,
    urban: 54,
  },
  UKR_POD: {
    unemployment: 12,
    growth: 3.2,
    poverty: 24,
    costOfLiving: 96,
    powerGrid: 85,
    infraGap: 38,
    lifeExp: 70,
    urban: 50,
  },
  UKR_DON: {
    unemployment: 21,
    growth: 1.2,
    poverty: 34,
    costOfLiving: 92,
    powerGrid: 62,
    infraGap: 68,
    lifeExp: 66,
    urban: 79,
  },
  UKR_DNI: {
    unemployment: 14,
    growth: 2.8,
    poverty: 24,
    costOfLiving: 100,
    powerGrid: 76,
    infraGap: 48,
    lifeExp: 69,
    urban: 75,
  },
  UKR_SOU: {
    unemployment: 16,
    growth: 2.4,
    poverty: 27,
    costOfLiving: 98,
    powerGrid: 74,
    infraGap: 52,
    lifeExp: 69,
    urban: 65,
  },
};

export const ukrStateMetrics2027: StateMetrics[] = ukrRegions2027.map((region) => {
  const id = String(region._id);
  const s = FRONT_STRESS[id] ?? FRONT_STRESS.UKR_KYI;
  const gdpPerCapitaUah = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapitaUah * 0.52) / 1000) * 1000;

  return withUniformMetricSet({
    _id: id,
    countryId: "UKR",
    economic: {
      unemploymentRate: mv(s.unemployment),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(s.growth),
      povertyRate: mv(s.poverty),
      costOfLiving: mv(s.costOfLiving),
      smallBusinessFormation: mv(4.5),
      laborParticipation: mv(58),
      matchingFriction: mv(8),
      tradeBalance: mv(-14),
      productivityGrowth: mv(1.8),
      rdIntensity: mv(0.6),
      exportDependency: mv(34),
      manufacturingCompetitiveness: mv(52),
    },
    education: {
      highSchoolGradRate: mv(91),
      testPerformance: mv(74),
      educationSpending: mv(1050),
      literacyRate: mv(99),
      workforceSkill: mv(64),
      apprenticeshipRate: mv(6),
    },
    healthcare: {
      uninsuredRate: mv(6),
      affordabilityIndex: mv(50),
      physicianRate: mv(3.1),
      lifeExpectancy: mv(s.lifeExp),
      preventableMortality: mv(460),
      publicHealthPreparedness: mv(56),
    },
    infrastructure: {
      roadCondition: mv(52),
      broadbandAccess: mv(84),
      publicTransit: mv(54),
      waterQuality: mv(66),
      powerGridReliability: mv(s.powerGrid),
      infrastructureInvestmentGap: mv(s.infraGap),
    },
    publicSafety: {
      crimeRate: mv(2100),
      violentCrimeRate: mv(95),
      policePerCapita: mv(3.2),
      incarcerationRate: mv(125),
      recidivismRate: mv(36),
      publicSafetyConfidence: mv(52),
    },
    environment: {
      airQuality: mv(id === "UKR_DON" || id === "UKR_DNI" ? 50 : 62),
      renewableEnergy: mv(12),
      carbonEmissions: mv(4.2),
      recyclingRate: mv(18),
      climateResilience: mv(48),
      protectedLand: mv(8),
    },
    social: {
      socialMobility: mv(46),
      incomeInequality: mv(38),
      homelessnessRate: mv(6),
      foodInsecurity: mv(14),
      civicParticipation: mv(62),
      socialCohesion: mv(70),
      housingSupplyGrowth: mv(-1),
    },
    governance: {
      governmentTransparency: mv(46),
      budgetBalance: mv(-18.5),
      debtToGdp: mv(95),
      corruptionIndex: mv(44),
      voterTurnout: mv(65),
      publicTrust: mv(54),
      coDeterminationQuality: mv(38),
    },
    population: {
      populationGrowth: mv(-1.2),
      urbanizationRate: mv(s.urban),
      medianAge: mv(42),
      migrationRate: mv(-0.8),
    },
    mediaInformation: {
      mediaPolarization: mv(44),
      disinformationRisk: mv(62),
      pressFreedom: mv(56),
      socialMediaSentiment: mv(-12),
      newsTrust: mv(48),
    },
  } as StateMetrics);
});

export default ukrStateMetrics2027;
