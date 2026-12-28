import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { arRegions2027 } from "./arRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * Argentina 2027 regional baseline metrics (continuity calibration).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.52 labor-share scaling).
 */
export const arStateMetrics2027: StateMetrics[] = arRegions2027.map((region) => {
  const id = String(region._id);
  const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapita * 0.52) / 50_000) * 50_000;
  const isCore = id === "AR_BA" || id === "AR_COR" || id === "AR_SFE";
  const isPat = id === "AR_PAT";
  const isNorth = id === "AR_NOA" || id === "AR_NEA";

  return withUniformMetricSet({
    _id: id,
    countryId: "AR",
    economic: {
      unemploymentRate: mv(isPat ? 5.1 : isNorth ? 8.1 : id === "AR_CUY" ? 6.2 : 7.1),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(isPat ? 5.2 : id === "AR_NOA" ? 3.6 : isCore ? 3.2 : 2.5),
      povertyRate: mv(isPat ? 24 : isNorth ? 44 : 34),
      costOfLiving: mv(isPat ? 112 : id === "AR_BA" ? 100 : isNorth ? 82 : 90),
      smallBusinessFormation: mv(isCore ? 10 : isPat ? 11 : 7),
      laborParticipation: mv(isPat ? 68 : isCore ? 64 : 56),
      matchingFriction: mv(11),
      tradeBalance: mv(isPat ? 14.5 : id === "AR_SFE" ? 8.4 : id === "AR_NOA" ? 3.8 : 1.2),
      productivityGrowth: mv(isPat ? 3.0 : isCore ? 2.1 : 1.3),
      rdIntensity: mv(id === "AR_BA" ? 0.9 : id === "AR_COR" ? 0.8 : 0.4),
      exportDependency: mv(isPat ? 48 : id === "AR_SFE" ? 42 : id === "AR_NOA" ? 34 : 24),
      manufacturingCompetitiveness: mv(isCore ? 62 : id === "AR_CUY" ? 56 : 46),
    },
    education: {
      highSchoolGradRate: mv(isPat ? 80 : isCore ? 76 : 64),
      testPerformance: mv(isCore ? 60 : isPat ? 62 : 50),
      educationSpending: mv(isPat ? 920_000 : isCore ? 780_000 : 620_000),
      literacyRate: mv(isNorth ? 97 : 99),
      workforceSkill: mv(isCore ? 64 : isPat ? 66 : 52),
      apprenticeshipRate: mv(12),
    },
    healthcare: {
      uninsuredRate: mv(isPat ? 28 : isNorth ? 48 : 36),
      affordabilityIndex: mv(58),
      physicianRate: mv(id === "AR_BA" ? 4.2 : isCore ? 3.4 : 2.2),
      lifeExpectancy: mv(isCore ? 78 : isPat ? 77 : 75),
      preventableMortality: mv(isNorth ? 260 : 210),
      publicHealthPreparedness: mv(isCore ? 66 : 54),
    },
    infrastructure: {
      roadCondition: mv(isCore ? 64 : isPat ? 58 : 48),
      broadbandAccess: mv(isCore ? 84 : isPat ? 80 : 66),
      publicTransit: mv(id === "AR_BA" ? 68 : isCore ? 48 : 32),
      waterQuality: mv(isCore ? 84 : isPat ? 86 : 70),
      powerGridReliability: mv(isPat ? 82 : isCore ? 74 : 64),
      infrastructureInvestmentGap: mv(isNorth ? 34 : 26),
    },
    publicSafety: {
      crimeRate: mv(isNorth ? 2400 : id === "AR_SFE" ? 3100 : 2800),
      violentCrimeRate: mv(id === "AR_SFE" ? 290 : isPat ? 180 : 220),
      policePerCapita: mv(3.1),
      incarcerationRate: mv(240),
      recidivismRate: mv(36),
      publicSafetyConfidence: mv(isPat ? 54 : 44),
    },
    environment: {
      airQuality: mv(isPat ? 90 : id === "AR_BA" ? 66 : 76),
      renewableEnergy: mv(isPat ? 46 : id === "AR_CUY" ? 34 : 22),
      carbonEmissions: mv(isPat ? 6.2 : 3.9),
      recyclingRate: mv(14),
      climateResilience: mv(isPat ? 66 : isCore ? 58 : 50),
      protectedLand: mv(isPat ? 24 : 11),
    },
    social: {
      socialMobility: mv(isCore ? 52 : isPat ? 56 : 42),
      incomeInequality: mv(41),
      homelessnessRate: mv(1.8),
      foodInsecurity: mv(isNorth ? 24 : 16),
      civicParticipation: mv(74),
      socialCohesion: mv(52),
      housingSupplyGrowth: mv(1.6),
    },
    governance: {
      governmentTransparency: mv(isCore ? 54 : 46),
      budgetBalance: mv(-0.4),
      debtToGdp: mv(78),
      corruptionIndex: mv(39),
      voterTurnout: mv(74),
      publicTrust: mv(42),
      coDeterminationQuality: mv(48),
    },
    population: {
      populationGrowth: mv(isPat ? 1.4 : isNorth ? 1.0 : 0.6),
      urbanizationRate: mv(id === "AR_BA" ? 96 : isCore ? 88 : 74),
      medianAge: mv(32),
      migrationRate: mv(isPat ? 2.2 : isNorth ? -0.6 : 0.4),
    },
    mediaInformation: {
      mediaPolarization: mv(68),
      disinformationRisk: mv(52),
      pressFreedom: mv(64),
      socialMediaSentiment: mv(-6),
      newsTrust: mv(36),
    },
  } as StateMetrics);
});

export default arStateMetrics2027;
