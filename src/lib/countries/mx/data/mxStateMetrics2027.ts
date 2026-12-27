import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { mxRegions2027 } from "./mxRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * Mexico 2027 regional baseline metrics (continuity calibration).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.52 labor-share scaling).
 */
export const mxStateMetrics2027: StateMetrics[] = mxRegions2027.map((region) => {
  const id = String(region._id);
  const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapita * 0.52) / 500) * 500;
  const isNorth = id === "MX_NOR";
  const isCore = id === "MX_CEN" || isNorth;
  const isSouth = id === "MX_SUR";

  return withUniformMetricSet({
    _id: id,
    countryId: "MX",
    economic: {
      unemploymentRate: mv(isNorth ? 2.5 : isCore ? 2.9 : isSouth ? 3.5 : 3.0),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(isNorth ? 3.0 : isCore ? 2.2 : isSouth ? 1.5 : 2.1),
      povertyRate: mv(isNorth ? 16 : isCore ? 26 : isSouth ? 46 : 30),
      costOfLiving: mv(id === "MX_CEN" ? 96 : isNorth ? 94 : isSouth ? 72 : 82),
      smallBusinessFormation: mv(isCore ? 10 : 7),
      laborParticipation: mv(isCore ? 63 : isSouth ? 56 : 60),
      matchingFriction: mv(8),
      tradeBalance: mv(isNorth ? 5.8 : -0.6),
      productivityGrowth: mv(isNorth ? 2.2 : 1.3),
      rdIntensity: mv(isCore ? 0.6 : 0.2),
      exportDependency: mv(isNorth ? 64 : id === "MX_OCC" ? 38 : 22),
      manufacturingCompetitiveness: mv(isNorth ? 78 : id === "MX_OCC" ? 72 : 52),
    },
    education: {
      highSchoolGradRate: mv(isCore ? 68 : isSouth ? 50 : 60),
      testPerformance: mv(isCore ? 62 : isSouth ? 50 : 56),
      educationSpending: mv(isCore ? 16_000 : 12_500),
      literacyRate: mv(isSouth ? 90 : 96),
      workforceSkill: mv(isNorth ? 66 : isCore ? 62 : 48),
      apprenticeshipRate: mv(isNorth ? 16 : 10),
    },
    healthcare: {
      uninsuredRate: mv(isSouth ? 34 : 22),
      affordabilityIndex: mv(64),
      physicianRate: mv(id === "MX_CEN" ? 3.2 : isSouth ? 1.6 : 2.3),
      lifeExpectancy: mv(isCore ? 76 : isSouth ? 73 : 75),
      preventableMortality: mv(isSouth ? 310 : 250),
      publicHealthPreparedness: mv(60),
    },
    infrastructure: {
      roadCondition: mv(isNorth ? 70 : isCore ? 64 : isSouth ? 46 : 58),
      broadbandAccess: mv(isCore ? 82 : isSouth ? 54 : 70),
      publicTransit: mv(id === "MX_CEN" ? 68 : 42),
      waterQuality: mv(isCore ? 72 : isSouth ? 56 : 64),
      powerGridReliability: mv(isNorth ? 80 : 74),
      infrastructureInvestmentGap: mv(isSouth ? 34 : 22),
    },
    publicSafety: {
      crimeRate: mv(isSouth ? 3200 : isNorth ? 2800 : 2500),
      violentCrimeRate: mv(isNorth ? 480 : isSouth ? 520 : 390),
      policePerCapita: mv(2.4),
      incarcerationRate: mv(185),
      recidivismRate: mv(34),
      publicSafetyConfidence: mv(44),
    },
    environment: {
      airQuality: mv(id === "MX_CEN" ? 42 : isNorth ? 56 : 68),
      renewableEnergy: mv(isSouth ? 34 : 24),
      carbonEmissions: mv(3.8),
      recyclingRate: mv(14),
      climateResilience: mv(isSouth ? 46 : 56),
      protectedLand: mv(id === "MX_PEN" ? 20 : 12),
    },
    social: {
      socialMobility: mv(isNorth ? 56 : isSouth ? 38 : 48),
      incomeInequality: mv(isSouth ? 49 : 44),
      homelessnessRate: mv(1.2),
      foodInsecurity: mv(isSouth ? 26 : 14),
      civicParticipation: mv(56),
      socialCohesion: mv(58),
      housingSupplyGrowth: mv(2.1),
    },
    governance: {
      governmentTransparency: mv(48),
      budgetBalance: mv(-3.8),
      debtToGdp: mv(51),
      corruptionIndex: mv(34),
      voterTurnout: mv(61),
      publicTrust: mv(54),
      coDeterminationQuality: mv(42),
    },
    population: {
      populationGrowth: mv(isSouth ? 0.9 : 0.7),
      urbanizationRate: mv(id === "MX_CEN" ? 90 : isNorth ? 86 : isSouth ? 56 : 76),
      medianAge: mv(isSouth ? 27 : 31),
      migrationRate: mv(isNorth ? 1.4 : isSouth ? -0.9 : 0.2),
    },
    mediaInformation: {
      mediaPolarization: mv(58),
      disinformationRisk: mv(50),
      pressFreedom: mv(44),
      socialMediaSentiment: mv(2),
      newsTrust: mv(42),
    },
  } as StateMetrics);
});

export default mxStateMetrics2027;
