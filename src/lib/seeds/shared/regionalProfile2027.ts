import type { State } from "@/lib/db/types/state";
import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";

export interface RegionMetricProfile2027 {
  unemploymentRate: number;
  gdpGrowth: number;
  povertyRate: number;
  costOfLiving: number;
  smallBusinessFormation: number;
  laborParticipation: number;
  matchingFriction: number;
  tradeBalance: number;
  productivityGrowth: number;
  rdIntensity: number;
  exportDependency: number;
  manufacturingCompetitiveness: number;
  highSchoolGradRate: number;
  testPerformance: number;
  educationSpending: number;
  literacyRate: number;
  workforceSkill: number;
  apprenticeshipRate: number;
  uninsuredRate: number;
  affordabilityIndex: number;
  physicianRate: number;
  lifeExpectancy: number;
  preventableMortality: number;
  publicHealthPreparedness: number;
  roadCondition: number;
  broadbandAccess: number;
  publicTransit: number;
  waterQuality: number;
  powerGridReliability: number;
  infrastructureInvestmentGap: number;
  crimeRate: number;
  violentCrimeRate: number;
  policePerCapita: number;
  incarcerationRate: number;
  recidivismRate: number;
  publicSafetyConfidence: number;
  airQuality: number;
  renewableEnergy: number;
  carbonEmissions: number;
  recyclingRate: number;
  climateResilience: number;
  protectedLand: number;
  socialMobility: number;
  incomeInequality: number;
  homelessnessRate: number;
  foodInsecurity: number;
  civicParticipation: number;
  socialCohesion: number;
  housingSupplyGrowth: number;
  governmentTransparency: number;
  budgetBalance: number;
  debtToGdp: number;
  corruptionIndex: number;
  voterTurnout: number;
  publicTrust: number;
  coDeterminationQuality: number;
  populationGrowth: number;
  urbanizationRate: number;
  medianAge: number;
  migrationRate: number;
  mediaPolarization: number;
  disinformationRisk: number;
  pressFreedom: number;
  socialMediaSentiment: number;
  newsTrust: number;
}

function mv(value: number): StateMetricValue {
  return { value };
}

export function buildRegionalStateMetrics2027(
  countryId: string,
  regions: readonly State[],
  profiles: Readonly<Record<string, RegionMetricProfile2027>>,
  options: { incomeShare: number; incomeRoundStep: number }
): StateMetrics[] {
  return regions.map((region) => {
    const id = String(region._id);
    const p = profiles[id];
    if (!p) throw new Error(`Missing 2027 metric profile for ${countryId}:${id}`);
    const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
    const medianIncome =
      Math.round((gdpPerCapita * options.incomeShare) / options.incomeRoundStep) *
      options.incomeRoundStep;

    return withUniformMetricSet({
      _id: id,
      countryId,
      economic: {
        unemploymentRate: mv(p.unemploymentRate),
        medianIncome: mv(medianIncome),
        gdpGrowth: mv(p.gdpGrowth),
        povertyRate: mv(p.povertyRate),
        costOfLiving: mv(p.costOfLiving),
        smallBusinessFormation: mv(p.smallBusinessFormation),
        laborParticipation: mv(p.laborParticipation),
        matchingFriction: mv(p.matchingFriction),
        tradeBalance: mv(p.tradeBalance),
        productivityGrowth: mv(p.productivityGrowth),
        rdIntensity: mv(p.rdIntensity),
        exportDependency: mv(p.exportDependency),
        manufacturingCompetitiveness: mv(p.manufacturingCompetitiveness),
      },
      education: {
        highSchoolGradRate: mv(p.highSchoolGradRate),
        testPerformance: mv(p.testPerformance),
        educationSpending: mv(p.educationSpending),
        literacyRate: mv(p.literacyRate),
        workforceSkill: mv(p.workforceSkill),
        apprenticeshipRate: mv(p.apprenticeshipRate),
      },
      healthcare: {
        uninsuredRate: mv(p.uninsuredRate),
        affordabilityIndex: mv(p.affordabilityIndex),
        physicianRate: mv(p.physicianRate),
        lifeExpectancy: mv(p.lifeExpectancy),
        preventableMortality: mv(p.preventableMortality),
        publicHealthPreparedness: mv(p.publicHealthPreparedness),
      },
      infrastructure: {
        roadCondition: mv(p.roadCondition),
        broadbandAccess: mv(p.broadbandAccess),
        publicTransit: mv(p.publicTransit),
        waterQuality: mv(p.waterQuality),
        powerGridReliability: mv(p.powerGridReliability),
        infrastructureInvestmentGap: mv(p.infrastructureInvestmentGap),
      },
      publicSafety: {
        crimeRate: mv(p.crimeRate),
        violentCrimeRate: mv(p.violentCrimeRate),
        policePerCapita: mv(p.policePerCapita),
        incarcerationRate: mv(p.incarcerationRate),
        recidivismRate: mv(p.recidivismRate),
        publicSafetyConfidence: mv(p.publicSafetyConfidence),
      },
      environment: {
        airQuality: mv(p.airQuality),
        renewableEnergy: mv(p.renewableEnergy),
        carbonEmissions: mv(p.carbonEmissions),
        recyclingRate: mv(p.recyclingRate),
        climateResilience: mv(p.climateResilience),
        protectedLand: mv(p.protectedLand),
      },
      social: {
        socialMobility: mv(p.socialMobility),
        incomeInequality: mv(p.incomeInequality),
        homelessnessRate: mv(p.homelessnessRate),
        foodInsecurity: mv(p.foodInsecurity),
        civicParticipation: mv(p.civicParticipation),
        socialCohesion: mv(p.socialCohesion),
        housingSupplyGrowth: mv(p.housingSupplyGrowth),
      },
      governance: {
        governmentTransparency: mv(p.governmentTransparency),
        budgetBalance: mv(p.budgetBalance),
        debtToGdp: mv(p.debtToGdp),
        corruptionIndex: mv(p.corruptionIndex),
        voterTurnout: mv(p.voterTurnout),
        publicTrust: mv(p.publicTrust),
        coDeterminationQuality: mv(p.coDeterminationQuality),
      },
      population: {
        populationGrowth: mv(p.populationGrowth),
        urbanizationRate: mv(p.urbanizationRate),
        medianAge: mv(p.medianAge),
        migrationRate: mv(p.migrationRate),
      },
      mediaInformation: {
        mediaPolarization: mv(p.mediaPolarization),
        disinformationRisk: mv(p.disinformationRisk),
        pressFreedom: mv(p.pressFreedom),
        socialMediaSentiment: mv(p.socialMediaSentiment),
        newsTrust: mv(p.newsTrust),
      },
    } as StateMetrics);
  });
}
