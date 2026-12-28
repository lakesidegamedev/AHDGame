import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { inRegions2027 } from "./inRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * India 2027 regional baseline metrics (continuity calibration).
 * Median income is derived from each macro-region's own authored GDP and
 * population (0.55 labor-share scaling).
 */
export const inStateMetrics2027: StateMetrics[] = inRegions2027.map((region) => {
  const id = String(region._id);
  const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapita * 0.55) / 1000) * 1000;
  const isAdvanced = id === "IN_SOU" || id === "IN_WES";
  const isLagging = id === "IN_EAS" || id === "IN_NE";

  return withUniformMetricSet({
    _id: id,
    countryId: "IN",
    economic: {
      unemploymentRate: mv(isAdvanced ? 5.5 : isLagging ? 8.2 : 7.2),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(isAdvanced ? 7.2 : 6.1),
      povertyRate: mv(isAdvanced ? 11 : isLagging ? 24 : 18),
      costOfLiving: mv(isAdvanced ? 115 : 88),
      smallBusinessFormation: mv(isAdvanced ? 8 : 5),
      laborParticipation: mv(isAdvanced ? 58 : 52),
      matchingFriction: mv(8),
      tradeBalance: mv(-2.5),
      productivityGrowth: mv(isAdvanced ? 5.0 : 3.8),
      rdIntensity: mv(isAdvanced ? 1.1 : 0.5),
      exportDependency: mv(isAdvanced ? 28 : 16),
      manufacturingCompetitiveness: mv(isAdvanced ? 66 : 48),
    },
    education: {
      highSchoolGradRate: mv(isAdvanced ? 78 : isLagging ? 58 : 66),
      testPerformance: mv(isAdvanced ? 72 : 58),
      educationSpending: mv(isAdvanced ? 950 : 620),
      literacyRate: mv(isAdvanced ? 88 : isLagging ? 74 : 79),
      workforceSkill: mv(isAdvanced ? 64 : 48),
      apprenticeshipRate: mv(7),
    },
    healthcare: {
      uninsuredRate: mv(isAdvanced ? 22 : 38),
      affordabilityIndex: mv(isAdvanced ? 54 : 44),
      physicianRate: mv(isAdvanced ? 1.4 : 0.8),
      lifeExpectancy: mv(isAdvanced ? 74 : isLagging ? 69 : 71),
      preventableMortality: mv(isAdvanced ? 420 : 540),
      publicHealthPreparedness: mv(isAdvanced ? 56 : 44),
    },
    infrastructure: {
      roadCondition: mv(isAdvanced ? 62 : 48),
      broadbandAccess: mv(isAdvanced ? 72 : 52),
      publicTransit: mv(isAdvanced ? 58 : 42),
      waterQuality: mv(isAdvanced ? 56 : 42),
      powerGridReliability: mv(isAdvanced ? 88 : 76),
      infrastructureInvestmentGap: mv(34),
    },
    publicSafety: {
      crimeRate: mv(2100),
      violentCrimeRate: mv(120),
      policePerCapita: mv(1.6),
      incarcerationRate: mv(42),
      recidivismRate: mv(32),
      publicSafetyConfidence: mv(54),
    },
    environment: {
      airQuality: mv(id === "IN_NOR" ? 32 : id === "IN_SOU" ? 58 : 46),
      renewableEnergy: mv(isAdvanced ? 28 : 16),
      carbonEmissions: mv(2.2),
      recyclingRate: mv(18),
      climateResilience: mv(isAdvanced ? 48 : 38),
      protectedLand: mv(5.5),
    },
    social: {
      socialMobility: mv(isAdvanced ? 52 : 42),
      incomeInequality: mv(54),
      homelessnessRate: mv(4),
      foodInsecurity: mv(isLagging ? 18 : 12),
      civicParticipation: mv(58),
      socialCohesion: mv(54),
      housingSupplyGrowth: mv(3.2),
    },
    governance: {
      governmentTransparency: mv(48),
      budgetBalance: mv(-6.8),
      debtToGdp: mv(82),
      corruptionIndex: mv(44),
      voterTurnout: mv(66),
      publicTrust: mv(52),
      coDeterminationQuality: mv(34),
    },
    population: {
      populationGrowth: mv(isAdvanced ? 0.5 : 1.1),
      urbanizationRate: mv(isAdvanced ? 43 : 25),
      medianAge: mv(isAdvanced ? 32 : 26),
      migrationRate: mv(isAdvanced ? 0.4 : -0.4),
    },
    mediaInformation: {
      mediaPolarization: mv(62),
      disinformationRisk: mv(54),
      pressFreedom: mv(42),
      socialMediaSentiment: mv(4),
      newsTrust: mv(44),
    },
  } as StateMetrics);
});

export default inStateMetrics2027;
