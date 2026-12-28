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
 * with stronger resilience in Kyiv and Western Ukraine, plus distinct sector,
 * broadband, renewable, and demographic profiles per region.
 */
interface RegionalProfile {
  unemployment: number;
  growth: number;
  poverty: number;
  costOfLiving: number;
  smallBiz: number;
  rdIntensity: number;
  exportDep: number;
  mfgComp: number;
  road: number;
  broadband: number;
  transit: number;
  powerGrid: number;
  infraGap: number;
  airQuality: number;
  renewables: number;
  homelessness: number;
  foodInsec: number;
  housingGrowth: number;
  publicTrust: number;
  popGrowth: number;
  medianAge: number;
  migration: number;
  lifeExp: number;
  urban: number;
}

const FRONT_STRESS: Record<string, RegionalProfile> = {
  UKR_KYI: {
    unemployment: 11,
    growth: 3.8,
    poverty: 18,
    costOfLiving: 118,
    smallBiz: 6.4,
    rdIntensity: 1.1,
    exportDep: 28,
    mfgComp: 56,
    road: 62,
    broadband: 92,
    transit: 72,
    powerGrid: 86,
    infraGap: 36,
    airQuality: 58,
    renewables: 11,
    homelessness: 4,
    foodInsec: 9,
    housingGrowth: 0.5,
    publicTrust: 58,
    popGrowth: -0.4,
    medianAge: 40,
    migration: 0.9,
    lifeExp: 71,
    urban: 74,
  },
  UKR_WES: {
    unemployment: 10,
    growth: 4.1,
    poverty: 20,
    costOfLiving: 104,
    smallBiz: 5.8,
    rdIntensity: 0.85,
    exportDep: 36,
    mfgComp: 58,
    road: 60,
    broadband: 88,
    transit: 56,
    powerGrid: 90,
    infraGap: 30,
    airQuality: 68,
    renewables: 18,
    homelessness: 5,
    foodInsec: 10,
    housingGrowth: 1.2,
    publicTrust: 60,
    popGrowth: -0.2,
    medianAge: 40,
    migration: 1.4,
    lifeExp: 72,
    urban: 54,
  },
  UKR_POD: {
    unemployment: 12,
    growth: 3.2,
    poverty: 24,
    costOfLiving: 96,
    smallBiz: 4.6,
    rdIntensity: 0.45,
    exportDep: 38,
    mfgComp: 46,
    road: 54,
    broadband: 82,
    transit: 46,
    powerGrid: 85,
    infraGap: 38,
    airQuality: 66,
    renewables: 15,
    homelessness: 4,
    foodInsec: 11,
    housingGrowth: -0.2,
    publicTrust: 55,
    popGrowth: -1.1,
    medianAge: 43,
    migration: -0.4,
    lifeExp: 70,
    urban: 50,
  },
  UKR_DON: {
    unemployment: 21,
    growth: 1.2,
    poverty: 34,
    costOfLiving: 92,
    smallBiz: 2.2,
    rdIntensity: 0.35,
    exportDep: 22,
    mfgComp: 38,
    road: 34,
    broadband: 68,
    transit: 38,
    powerGrid: 62,
    infraGap: 68,
    airQuality: 48,
    renewables: 7,
    homelessness: 14,
    foodInsec: 24,
    housingGrowth: -5.5,
    publicTrust: 46,
    popGrowth: -3.2,
    medianAge: 45,
    migration: -3.8,
    lifeExp: 66,
    urban: 79,
  },
  UKR_DNI: {
    unemployment: 14,
    growth: 2.8,
    poverty: 24,
    costOfLiving: 100,
    smallBiz: 4.2,
    rdIntensity: 0.65,
    exportDep: 42,
    mfgComp: 60,
    road: 48,
    broadband: 83,
    transit: 54,
    powerGrid: 76,
    infraGap: 48,
    airQuality: 46,
    renewables: 12,
    homelessness: 7,
    foodInsec: 14,
    housingGrowth: -1.4,
    publicTrust: 52,
    popGrowth: -1.4,
    medianAge: 43,
    migration: -1.2,
    lifeExp: 69,
    urban: 75,
  },
  UKR_SOU: {
    unemployment: 16,
    growth: 2.4,
    poverty: 27,
    costOfLiving: 98,
    smallBiz: 3.8,
    rdIntensity: 0.4,
    exportDep: 44,
    mfgComp: 46,
    road: 46,
    broadband: 78,
    transit: 48,
    powerGrid: 74,
    infraGap: 52,
    airQuality: 60,
    renewables: 16,
    homelessness: 8,
    foodInsec: 16,
    housingGrowth: -2.0,
    publicTrust: 49,
    popGrowth: -1.8,
    medianAge: 42,
    migration: -1.9,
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
      smallBusinessFormation: mv(s.smallBiz),
      laborParticipation: mv(58),
      matchingFriction: mv(8),
      tradeBalance: mv(-14),
      productivityGrowth: mv(1.8),
      rdIntensity: mv(s.rdIntensity),
      exportDependency: mv(s.exportDep),
      manufacturingCompetitiveness: mv(s.mfgComp),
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
      roadCondition: mv(s.road),
      broadbandAccess: mv(s.broadband),
      publicTransit: mv(s.transit),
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
      airQuality: mv(s.airQuality),
      renewableEnergy: mv(s.renewables),
      carbonEmissions: mv(4.2),
      recyclingRate: mv(18),
      climateResilience: mv(48),
      protectedLand: mv(8),
    },
    social: {
      socialMobility: mv(46),
      incomeInequality: mv(38),
      homelessnessRate: mv(s.homelessness),
      foodInsecurity: mv(s.foodInsec),
      civicParticipation: mv(62),
      socialCohesion: mv(70),
      housingSupplyGrowth: mv(s.housingGrowth),
    },
    governance: {
      governmentTransparency: mv(46),
      budgetBalance: mv(-18.5),
      debtToGdp: mv(95),
      corruptionIndex: mv(44),
      voterTurnout: mv(65),
      publicTrust: mv(s.publicTrust),
      coDeterminationQuality: mv(38),
    },
    population: {
      populationGrowth: mv(s.popGrowth),
      urbanizationRate: mv(s.urban),
      medianAge: mv(s.medianAge),
      migrationRate: mv(s.migration),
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
