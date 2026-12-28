import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";
import { auRegions2027 } from "./auRegions2027";

function mv(value: number, trend?: number): StateMetricValue {
  return trend !== undefined ? { value, trend } : { value };
}

/**
 * Australia 2027 regional baseline metrics (continuity calibration).
 */
export const auStateMetrics2027: StateMetrics[] = auRegions2027.map((region) => {
  const id = String(region._id);
  const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
  const medianIncome = Math.round((gdpPerCapita * 0.58) / 1000) * 1000;
  const isResourceRich = id === "AU_WA" || id === "AU_QLD" || id === "AU_NT";
  const isCapital = id === "AU_ACT";

  return withUniformMetricSet({
    _id: id,
    countryId: "AU",
    economic: {
      unemploymentRate: mv(isCapital ? 3.4 : isResourceRich ? 4.0 : 4.3),
      medianIncome: mv(medianIncome),
      gdpGrowth: mv(isResourceRich ? 2.5 : 2.0),
      povertyRate: mv(isCapital ? 7 : 11),
      costOfLiving: mv(id === "AU_NSW" || id === "AU_VIC" ? 118 : 104),
      smallBusinessFormation: mv(7.5),
      laborParticipation: mv(isCapital ? 72 : 66.5),
      matchingFriction: mv(4.5),
      tradeBalance: mv(isResourceRich ? 14 : 1.5),
      productivityGrowth: mv(1.2),
      rdIntensity: mv(isCapital ? 3.2 : 1.8),
      exportDependency: mv(isResourceRich ? 46 : 22),
      manufacturingCompetitiveness: mv(54),
    },
    education: {
      highSchoolGradRate: mv(isCapital ? 92 : 84),
      testPerformance: mv(isCapital ? 86 : 80),
      educationSpending: mv(1850),
      literacyRate: mv(99),
      workforceSkill: mv(isCapital ? 84 : 74),
      apprenticeshipRate: mv(11),
    },
    healthcare: {
      uninsuredRate: mv(4),
      affordabilityIndex: mv(76),
      physicianRate: mv(4.0),
      lifeExpectancy: mv(isCapital ? 84 : 83),
      preventableMortality: mv(210),
      publicHealthPreparedness: mv(76),
    },
    infrastructure: {
      roadCondition: mv(74),
      broadbandAccess: mv(94),
      publicTransit: mv(id === "AU_NSW" || id === "AU_VIC" ? 72 : 56),
      waterQuality: mv(86),
      powerGridReliability: mv(96),
      infrastructureInvestmentGap: mv(18),
    },
    publicSafety: {
      crimeRate: mv(2400),
      violentCrimeRate: mv(95),
      policePerCapita: mv(2.9),
      incarcerationRate: mv(160),
      recidivismRate: mv(40),
      publicSafetyConfidence: mv(72),
    },
    environment: {
      airQuality: mv(82),
      renewableEnergy: mv(id === "AU_SA" || id === "AU_TAS" ? 72 : 38),
      carbonEmissions: mv(isResourceRich ? 19 : 12),
      recyclingRate: mv(58),
      climateResilience: mv(64),
      protectedLand: mv(22),
    },
    social: {
      socialMobility: mv(68),
      incomeInequality: mv(34),
      homelessnessRate: mv(4.8),
      foodInsecurity: mv(6),
      civicParticipation: mv(78),
      socialCohesion: mv(70),
      housingSupplyGrowth: mv(1.8),
    },
    governance: {
      governmentTransparency: mv(76),
      budgetBalance: mv(-1.8),
      debtToGdp: mv(49.5),
      corruptionIndex: mv(75),
      voterTurnout: mv(90),
      publicTrust: mv(58),
      coDeterminationQuality: mv(58),
    },
    population: {
      populationGrowth: mv(isResourceRich ? 1.8 : 1.3),
      urbanizationRate: mv(isCapital ? 96 : id === "AU_TAS" ? 48 : 80),
      medianAge: mv(38),
      migrationRate: mv(1.1),
    },
    mediaInformation: {
      mediaPolarization: mv(48),
      disinformationRisk: mv(34),
      pressFreedom: mv(78),
      socialMediaSentiment: mv(6),
      newsTrust: mv(46),
    },
  } as StateMetrics);
});

export default auStateMetrics2027;
