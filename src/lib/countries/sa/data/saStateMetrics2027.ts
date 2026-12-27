import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { saRegions2027 } from "./saRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * Saudi Arabia 2027 regional baseline metrics (continuity calibration).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.55 labor-share scaling).
 */
export const saStateMetrics2027: StateMetrics[] = saRegions2027.map((region) => {
  const id = String(region._id);
  const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapita * 0.55) / 100) * 100;
  const isCore = id === "SA_RIY" || id === "SA_EAS";
  const isWest = id === "SA_MEK";

  return withUniformMetricSet({
    _id: id,
    countryId: "SA",
    economic: {
      unemploymentRate: mv(isCore ? 4.1 : isWest ? 5.0 : 5.7),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(isCore ? 3.5 : isWest ? 3.0 : 2.5),
      povertyRate: mv(isCore ? 6 : 11),
      costOfLiving: mv(id === "SA_RIY" ? 112 : isCore ? 104 : 88),
      smallBusinessFormation: mv(isCore ? 11 : 7),
      laborParticipation: mv(isCore ? 66 : 60),
      matchingFriction: mv(7),
      tradeBalance: mv(6.4),
      productivityGrowth: mv(isCore ? 2.4 : 1.7),
      rdIntensity: mv(isCore ? 1.8 : 0.9),
      exportDependency: mv(id === "SA_EAS" ? 68 : 34),
      manufacturingCompetitiveness: mv(id === "SA_EAS" ? 72 : 56),
    },
    education: {
      highSchoolGradRate: mv(88),
      testPerformance: mv(isCore ? 72 : 66),
      educationSpending: mv(isCore ? 6_200 : 5_000),
      literacyRate: mv(97),
      workforceSkill: mv(isCore ? 74 : 64),
      apprenticeshipRate: mv(14),
    },
    healthcare: {
      uninsuredRate: mv(3.0),
      affordabilityIndex: mv(78),
      physicianRate: mv(isCore ? 3.1 : 2.3),
      lifeExpectancy: mv(isCore ? 79 : 77),
      preventableMortality: mv(215),
      publicHealthPreparedness: mv(78),
    },
    infrastructure: {
      roadCondition: mv(84),
      broadbandAccess: mv(95),
      publicTransit: mv(id === "SA_RIY" ? 74 : 52),
      waterQuality: mv(84),
      powerGridReliability: mv(94),
      infrastructureInvestmentGap: mv(14),
    },
    publicSafety: {
      crimeRate: mv(820),
      violentCrimeRate: mv(30),
      policePerCapita: mv(3.6),
      incarcerationRate: mv(190),
      recidivismRate: mv(20),
      publicSafetyConfidence: mv(86),
    },
    environment: {
      airQuality: mv(id === "SA_EAS" ? 48 : 56),
      renewableEnergy: mv(8),
      carbonEmissions: mv(18.2),
      recyclingRate: mv(16),
      climateResilience: mv(54),
      protectedLand: mv(18),
    },
    social: {
      socialMobility: mv(isCore ? 56 : 50),
      incomeInequality: mv(44),
      homelessnessRate: mv(0.4),
      foodInsecurity: mv(5),
      civicParticipation: mv(52),
      socialCohesion: mv(72),
      housingSupplyGrowth: mv(3.2),
    },
    governance: {
      governmentTransparency: mv(52),
      budgetBalance: mv(-2.6),
      debtToGdp: mv(30),
      corruptionIndex: mv(54),
      voterTurnout: mv(58),
      publicTrust: mv(74),
      coDeterminationQuality: mv(36),
    },
    population: {
      populationGrowth: mv(isCore ? 2.1 : 1.4),
      urbanizationRate: mv(isCore ? 88 : isWest ? 84 : 62),
      medianAge: mv(31),
      migrationRate: mv(isCore ? 1.8 : 0.6),
    },
    mediaInformation: {
      mediaPolarization: mv(38),
      disinformationRisk: mv(40),
      pressFreedom: mv(24),
      socialMediaSentiment: mv(4),
      newsTrust: mv(58),
    },
  } as StateMetrics);
});

export default saStateMetrics2027;
