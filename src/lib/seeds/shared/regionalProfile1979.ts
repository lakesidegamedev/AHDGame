import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { buildRegionalStateMetrics2027, type RegionMetricProfile2027 } from "./regionalProfile2027";

export type RegionMetricProfile1979 = RegionMetricProfile2027;

/** Shared 1979 starting point; each country and region overrides its own facts. */
export const BASE_1979_METRIC_PROFILE: RegionMetricProfile2027 = {
  unemploymentRate: 6.0,
  gdpGrowth: 3.0,
  povertyRate: 35,
  costOfLiving: 25,
  smallBusinessFormation: 4.0,
  laborParticipation: 52,
  matchingFriction: 7.0,
  tradeBalance: -2.0,
  productivityGrowth: 1.8,
  rdIntensity: 0.4,
  exportDependency: 18,
  manufacturingCompetitiveness: 42,
  highSchoolGradRate: 25,
  testPerformance: 42,
  educationSpending: 80,
  literacyRate: 55,
  workforceSkill: 38,
  apprenticeshipRate: 4.0,
  uninsuredRate: 55,
  affordabilityIndex: 42,
  physicianRate: 0.5,
  lifeExpectancy: 58,
  preventableMortality: 1400,
  publicHealthPreparedness: 30,
  roadCondition: 42,
  broadbandAccess: 0,
  publicTransit: 35,
  waterQuality: 48,
  powerGridReliability: 55,
  infrastructureInvestmentGap: 42,
  crimeRate: 1600,
  violentCrimeRate: 160,
  policePerCapita: 1.4,
  incarcerationRate: 110,
  recidivismRate: 38,
  publicSafetyConfidence: 48,
  airQuality: 58,
  renewableEnergy: 10,
  carbonEmissions: 4.2,
  recyclingRate: 4,
  climateResilience: 32,
  protectedLand: 5,
  socialMobility: 32,
  incomeInequality: 48,
  homelessnessRate: 4,
  foodInsecurity: 22,
  civicParticipation: 42,
  socialCohesion: 44,
  housingSupplyGrowth: 1.8,
  governmentTransparency: 32,
  budgetBalance: -3.5,
  debtToGdp: 35,
  corruptionIndex: 32,
  voterTurnout: 58,
  publicTrust: 36,
  coDeterminationQuality: 18,
  populationGrowth: 2.0,
  urbanizationRate: 38,
  medianAge: 22,
  migrationRate: 0.4,
  mediaPolarization: 55,
  disinformationRisk: 55,
  pressFreedom: 32,
  socialMediaSentiment: 0,
  newsTrust: 34,
};

export function buildCore1979StateMetrics(
  countryId: string,
  regions: readonly State[],
  base: Partial<RegionMetricProfile1979>,
  regionOverrides: Readonly<Record<string, Partial<RegionMetricProfile1979>>>,
  options: { incomeShare: number; incomeRoundStep: number } = {
    incomeShare: 0.55,
    incomeRoundStep: 10,
  }
): StateMetrics[] {
  const profiles: Record<string, RegionMetricProfile2027> = {};
  for (const region of regions) {
    const id = String(region._id);
    profiles[id] = {
      ...BASE_1979_METRIC_PROFILE,
      ...base,
      ...(regionOverrides[id] ?? {}),
    };
  }
  return buildRegionalStateMetrics2027(countryId, regions, profiles, options);
}
