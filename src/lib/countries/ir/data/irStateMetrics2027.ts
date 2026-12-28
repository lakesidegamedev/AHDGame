import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { irRegions2027 } from "./irRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * Iran 2027 regional baseline metrics (continuity calibration, sanctioned energy
 * economy). Median income is derived from each macro-region's authored GDP and
 * population (0.55 labor-share scaling).
 */
export const irStateMetrics2027: StateMetrics[] = irRegions2027.map((region) => {
  const id = String(region._id);
  const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapita * 0.55) / 100_000) * 100_000;
  const isCapital = id === "IR_TEH";
  const isEnergy = id === "IR_KHU";
  const isIndustrial = id === "IR_ISF";

  return withUniformMetricSet({
    _id: id,
    countryId: "IR",
    economic: {
      unemploymentRate: mv(isCapital ? 8.4 : isEnergy ? 11.2 : isIndustrial ? 9.2 : 9.9),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(isCapital ? 2.1 : isEnergy ? 2.0 : isIndustrial ? 1.8 : 1.55),
      povertyRate: mv(isCapital ? 18 : 26),
      costOfLiving: mv(isCapital ? 124 : isIndustrial ? 96 : 86),
      smallBusinessFormation: mv(isCapital ? 6 : 4),
      laborParticipation: mv(isCapital ? 48 : 42),
      matchingFriction: mv(12),
      tradeBalance: mv(1.8),
      productivityGrowth: mv(isCapital ? 1.4 : 0.9),
      rdIntensity: mv(isCapital ? 1.2 : 0.6),
      exportDependency: mv(isEnergy ? 54 : 24),
      manufacturingCompetitiveness: mv(isIndustrial ? 62 : 48),
    },
    education: {
      highSchoolGradRate: mv(84),
      testPerformance: mv(isCapital ? 72 : 66),
      educationSpending: mv(isCapital ? 4_200 : 3_200),
      literacyRate: mv(91),
      workforceSkill: mv(isCapital ? 70 : 60),
      apprenticeshipRate: mv(11),
    },
    healthcare: {
      uninsuredRate: mv(8.0),
      affordabilityIndex: mv(60),
      physicianRate: mv(isCapital ? 2.4 : 1.4),
      lifeExpectancy: mv(isCapital ? 78 : 75),
      preventableMortality: mv(270),
      publicHealthPreparedness: mv(64),
    },
    infrastructure: {
      roadCondition: mv(66),
      broadbandAccess: mv(80),
      publicTransit: mv(isCapital ? 72 : 48),
      waterQuality: mv(68),
      powerGridReliability: mv(68),
      infrastructureInvestmentGap: mv(34),
    },
    publicSafety: {
      crimeRate: mv(1620),
      violentCrimeRate: mv(110),
      policePerCapita: mv(2.9),
      incarcerationRate: mv(225),
      recidivismRate: mv(32),
      publicSafetyConfidence: mv(58),
    },
    environment: {
      airQuality: mv(isCapital ? 34 : isEnergy ? 32 : 52),
      renewableEnergy: mv(6),
      carbonEmissions: mv(8.4),
      recyclingRate: mv(14),
      climateResilience: mv(42),
      protectedLand: mv(11),
    },
    social: {
      socialMobility: mv(isCapital ? 44 : 38),
      incomeInequality: mv(41),
      homelessnessRate: mv(1.8),
      foodInsecurity: mv(14),
      civicParticipation: mv(48),
      socialCohesion: mv(46),
      housingSupplyGrowth: mv(0.8),
    },
    governance: {
      governmentTransparency: mv(28),
      budgetBalance: mv(-4.8),
      debtToGdp: mv(36),
      corruptionIndex: mv(26),
      voterTurnout: mv(48),
      publicTrust: mv(34),
      coDeterminationQuality: mv(28),
    },
    population: {
      populationGrowth: mv(isCapital ? 1.1 : 0.7),
      urbanizationRate: mv(isCapital ? 92 : isIndustrial ? 76 : 64),
      medianAge: mv(34),
      migrationRate: mv(isCapital ? 0.5 : -0.4),
    },
    mediaInformation: {
      mediaPolarization: mv(62),
      disinformationRisk: mv(58),
      pressFreedom: mv(16),
      socialMediaSentiment: mv(-12),
      newsTrust: mv(32),
    },
  } as StateMetrics);
});

export default irStateMetrics2027;
