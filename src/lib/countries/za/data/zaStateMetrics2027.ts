import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { zaRegions2027 } from "./zaRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * South Africa 2027 regional baseline metrics (continuity calibration).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.52 labor-share scaling).
 */
export const zaStateMetrics2027: StateMetrics[] = zaRegions2027.map((region) => {
  const id = String(region._id);
  const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapita * 0.52) / 500) * 500;
  const isCore = id === "ZA_GAU" || id === "ZA_WCP";
  const isEast = id === "ZA_KZN";
  const isCape = id === "ZA_WCP";

  return withUniformMetricSet({
    _id: id,
    countryId: "ZA",
    economic: {
      unemploymentRate: mv(isCape ? 21.0 : id === "ZA_GAU" ? 29.0 : 34.5),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(isCape ? 2.4 : id === "ZA_GAU" ? 2.0 : 1.4),
      povertyRate: mv(isCape ? 24 : id === "ZA_GAU" ? 30 : 48),
      costOfLiving: mv(isCape ? 96 : id === "ZA_GAU" ? 94 : 78),
      smallBusinessFormation: mv(isCore ? 9 : 6),
      laborParticipation: mv(isCore ? 64 : 52),
      matchingFriction: mv(12),
      tradeBalance: mv(id === "ZA_NOR" ? 4.2 : 0.8),
      productivityGrowth: mv(isCore ? 1.8 : 1.0),
      rdIntensity: mv(isCore ? 0.9 : 0.4),
      exportDependency: mv(id === "ZA_NOR" ? 46 : isEast ? 32 : 24),
      manufacturingCompetitiveness: mv(id === "ZA_GAU" ? 64 : isEast ? 58 : 48),
    },
    education: {
      highSchoolGradRate: mv(isCape ? 78 : isCore ? 72 : 58),
      testPerformance: mv(isCape ? 64 : isCore ? 58 : 46),
      educationSpending: mv(isCore ? 9_200 : 7_200),
      literacyRate: mv(isCore ? 96 : 90),
      workforceSkill: mv(isCore ? 62 : 46),
      apprenticeshipRate: mv(10),
    },
    healthcare: {
      uninsuredRate: mv(isCape ? 68 : 78),
      affordabilityIndex: mv(56),
      physicianRate: mv(isCape ? 1.8 : id === "ZA_GAU" ? 1.5 : 0.7),
      lifeExpectancy: mv(isCape ? 69 : id === "ZA_GAU" ? 67 : 63),
      preventableMortality: mv(isCape ? 380 : 490),
      publicHealthPreparedness: mv(isCore ? 62 : 50),
    },
    infrastructure: {
      roadCondition: mv(isCape ? 76 : id === "ZA_GAU" ? 68 : 50),
      broadbandAccess: mv(isCore ? 82 : 64),
      publicTransit: mv(isCore ? 48 : 32),
      waterQuality: mv(isCape ? 84 : id === "ZA_GAU" ? 72 : 56),
      powerGridReliability: mv(isCape ? 74 : 58),
      infrastructureInvestmentGap: mv(isCape ? 20 : 34),
    },
    publicSafety: {
      crimeRate: mv(isCape ? 4200 : 3900),
      violentCrimeRate: mv(isCape ? 620 : id === "ZA_ECP" ? 680 : 590),
      policePerCapita: mv(2.6),
      incarcerationRate: mv(250),
      recidivismRate: mv(44),
      publicSafetyConfidence: mv(isCape ? 42 : 34),
    },
    environment: {
      airQuality: mv(id === "ZA_NOR" ? 44 : id === "ZA_GAU" ? 48 : 72),
      renewableEnergy: mv(isCape ? 26 : 14),
      carbonEmissions: mv(6.8),
      recyclingRate: mv(16),
      climateResilience: mv(isCape ? 60 : 48),
      protectedLand: mv(id === "ZA_NOR" ? 18 : 12),
    },
    social: {
      socialMobility: mv(isCore ? 46 : 36),
      incomeInequality: mv(63),
      homelessnessRate: mv(2.8),
      foodInsecurity: mv(isCape ? 14 : 26),
      civicParticipation: mv(54),
      socialCohesion: mv(48),
      housingSupplyGrowth: mv(1.8),
    },
    governance: {
      governmentTransparency: mv(isCape ? 68 : 50),
      budgetBalance: mv(-4.6),
      debtToGdp: mv(74),
      corruptionIndex: mv(41),
      voterTurnout: mv(59),
      publicTrust: mv(isCape ? 52 : 38),
      coDeterminationQuality: mv(46),
    },
    population: {
      populationGrowth: mv(isCore ? 1.5 : 1.0),
      urbanizationRate: mv(id === "ZA_GAU" ? 96 : isCape ? 88 : 52),
      medianAge: mv(28),
      migrationRate: mv(isCore ? 1.6 : -0.4),
    },
    mediaInformation: {
      mediaPolarization: mv(56),
      disinformationRisk: mv(48),
      pressFreedom: mv(74),
      socialMediaSentiment: mv(-4),
      newsTrust: mv(46),
    },
  } as StateMetrics);
});

export default zaStateMetrics2027;
