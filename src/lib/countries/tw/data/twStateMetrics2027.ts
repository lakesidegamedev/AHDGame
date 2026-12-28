import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { twRegions2027 } from "./twRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * Taiwan 2027 regional baseline metrics (continuity calibration).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.55 labor-share scaling).
 */
export const twStateMetrics2027: StateMetrics[] = twRegions2027.map((region) => {
  const id = String(region._id);
  const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapita * 0.55) / 10_000) * 10_000;
  const isNorth = id === "TW_NOR";
  const isWest = id === "TW_CEN" || id === "TW_SOU";

  return withUniformMetricSet({
    _id: id,
    countryId: "TW",
    economic: {
      unemploymentRate: mv(isNorth ? 3.1 : isWest ? 3.4 : 3.8),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(isNorth ? 3.5 : isWest ? 2.9 : 2.1),
      povertyRate: mv(isNorth ? 8 : isWest ? 11 : 14),
      costOfLiving: mv(isNorth ? 124 : isWest ? 102 : 94),
      smallBusinessFormation: mv(isNorth ? 10 : 8),
      laborParticipation: mv(isNorth ? 62 : 59),
      matchingFriction: mv(5),
      tradeBalance: mv(9.5),
      productivityGrowth: mv(isNorth ? 3.6 : isWest ? 2.5 : 1.7),
      rdIntensity: mv(isNorth ? 5.6 : isWest ? 2.8 : 1.2),
      exportDependency: mv(isNorth ? 68 : isWest ? 54 : 28),
      manufacturingCompetitiveness: mv(isNorth ? 92 : isWest ? 80 : 56),
    },
    education: {
      highSchoolGradRate: mv(95),
      testPerformance: mv(isNorth ? 85 : 79),
      educationSpending: mv(isNorth ? 6_200 : 5_200),
      literacyRate: mv(99),
      workforceSkill: mv(isNorth ? 88 : 77),
      apprenticeshipRate: mv(11),
    },
    healthcare: {
      uninsuredRate: mv(0.5),
      affordabilityIndex: mv(90),
      physicianRate: mv(isNorth ? 2.9 : 2.1),
      lifeExpectancy: mv(isNorth ? 83 : 80),
      preventableMortality: mv(190),
      publicHealthPreparedness: mv(88),
    },
    infrastructure: {
      roadCondition: mv(84),
      broadbandAccess: mv(95),
      publicTransit: mv(isNorth ? 90 : isWest ? 68 : 48),
      waterQuality: mv(88),
      powerGridReliability: mv(90),
      infrastructureInvestmentGap: mv(16),
    },
    publicSafety: {
      crimeRate: mv(980),
      violentCrimeRate: mv(38),
      policePerCapita: mv(2.9),
      incarcerationRate: mv(230),
      recidivismRate: mv(28),
      publicSafetyConfidence: mv(84),
    },
    environment: {
      airQuality: mv(isNorth ? 66 : id === "TW_EAS" ? 86 : 56),
      renewableEnergy: mv(14),
      carbonEmissions: mv(10.8),
      recyclingRate: mv(58),
      climateResilience: mv(66),
      protectedLand: mv(20),
    },
    social: {
      socialMobility: mv(isNorth ? 66 : 58),
      incomeInequality: mv(32),
      homelessnessRate: mv(0.5),
      foodInsecurity: mv(4),
      civicParticipation: mv(74),
      socialCohesion: mv(68),
      housingSupplyGrowth: mv(1.6),
    },
    governance: {
      governmentTransparency: mv(78),
      budgetBalance: mv(-0.8),
      debtToGdp: mv(31),
      corruptionIndex: mv(68),
      voterTurnout: mv(72),
      publicTrust: mv(58),
      coDeterminationQuality: mv(54),
    },
    population: {
      populationGrowth: mv(isNorth ? 0.1 : -0.3),
      urbanizationRate: mv(isNorth ? 88 : isWest ? 72 : 42),
      medianAge: mv(isNorth ? 44 : 46),
      migrationRate: mv(isNorth ? 0.4 : -0.2),
    },
    mediaInformation: {
      mediaPolarization: mv(64),
      disinformationRisk: mv(62),
      pressFreedom: mv(78),
      socialMediaSentiment: mv(2),
      newsTrust: mv(44),
    },
  } as StateMetrics);
});

export default twStateMetrics2027;
