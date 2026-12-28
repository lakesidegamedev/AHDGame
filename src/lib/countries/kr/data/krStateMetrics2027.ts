import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { krRegions2027 } from "./krRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * South Korea 2027 regional baseline metrics (continuity calibration).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.55 labor-share scaling).
 */
export const krStateMetrics2027: StateMetrics[] = krRegions2027.map((region) => {
  const id = String(region._id);
  const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapita * 0.55) / 100_000) * 100_000;
  const isCapital = id === "KR_SEO" || id === "KR_GYE";
  const isIndustrial = id === "KR_BUS" || id === "KR_CHU";

  return withUniformMetricSet({
    _id: id,
    countryId: "KR",
    economic: {
      unemploymentRate: mv(isCapital ? 2.8 : isIndustrial ? 3.0 : 3.3),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(isCapital ? 2.4 : isIndustrial ? 2.1 : 1.7),
      povertyRate: mv(isCapital ? 11 : 15),
      costOfLiving: mv(id === "KR_SEO" ? 132 : isCapital ? 116 : 96),
      smallBusinessFormation: mv(isCapital ? 9 : 6),
      laborParticipation: mv(isCapital ? 65 : 62),
      matchingFriction: mv(5),
      tradeBalance: mv(3.4),
      productivityGrowth: mv(isCapital ? 2.6 : 1.9),
      rdIntensity: mv(isCapital ? 5.2 : 3.8),
      exportDependency: mv(isIndustrial ? 48 : 36),
      manufacturingCompetitiveness: mv(isIndustrial ? 84 : 76),
    },
    education: {
      highSchoolGradRate: mv(96),
      testPerformance: mv(isCapital ? 86 : 80),
      educationSpending: mv(isCapital ? 6_800 : 5_600),
      literacyRate: mv(99),
      workforceSkill: mv(isCapital ? 86 : 78),
      apprenticeshipRate: mv(12),
    },
    healthcare: {
      uninsuredRate: mv(1.5),
      affordabilityIndex: mv(82),
      physicianRate: mv(isCapital ? 3.1 : 2.3),
      lifeExpectancy: mv(isCapital ? 84 : 82),
      preventableMortality: mv(185),
      publicHealthPreparedness: mv(86),
    },
    infrastructure: {
      roadCondition: mv(88),
      broadbandAccess: mv(98),
      publicTransit: mv(id === "KR_SEO" ? 95 : isCapital ? 84 : 68),
      waterQuality: mv(92),
      powerGridReliability: mv(98),
      infrastructureInvestmentGap: mv(10),
    },
    publicSafety: {
      crimeRate: mv(1150),
      violentCrimeRate: mv(45),
      policePerCapita: mv(2.6),
      incarcerationRate: mv(105),
      recidivismRate: mv(24),
      publicSafetyConfidence: mv(82),
    },
    environment: {
      airQuality: mv(isCapital ? 54 : 64),
      renewableEnergy: mv(12),
      carbonEmissions: mv(11.4),
      recyclingRate: mv(61),
      climateResilience: mv(72),
      protectedLand: mv(16),
    },
    social: {
      socialMobility: mv(isCapital ? 64 : 58),
      incomeInequality: mv(34),
      homelessnessRate: mv(0.6),
      foodInsecurity: mv(4),
      civicParticipation: mv(68),
      socialCohesion: mv(62),
      housingSupplyGrowth: mv(1.8),
    },
    governance: {
      governmentTransparency: mv(72),
      budgetBalance: mv(-1.8),
      debtToGdp: mv(54),
      corruptionIndex: mv(64),
      voterTurnout: mv(67),
      publicTrust: mv(54),
      coDeterminationQuality: mv(52),
    },
    population: {
      populationGrowth: mv(id === "KR_GYE" ? 0.3 : -0.3),
      urbanizationRate: mv(id === "KR_SEO" ? 95 : isCapital ? 84 : 66),
      medianAge: mv(isCapital ? 44 : 48),
      migrationRate: mv(id === "KR_GYE" ? 0.6 : -0.2),
    },
    mediaInformation: {
      mediaPolarization: mv(66),
      disinformationRisk: mv(44),
      pressFreedom: mv(70),
      socialMediaSentiment: mv(-2),
      newsTrust: mv(42),
    },
  } as StateMetrics);
});

export default krStateMetrics2027;
