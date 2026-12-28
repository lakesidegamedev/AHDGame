import type { State } from "@/lib/db/types/state";
import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/countries/ie/data/ieMetricPresets";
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

/**
 * Build calibrated 2027 regional StateMetrics records from per-region JSON profiles.
 * Median income is derived from each macro-region's authored GDP and population.
 */
export function buildStateMetricsFromProfiles(options: {
  countryId: StateMetrics["countryId"];
  regions: readonly State[];
  profiles: Record<string, RegionMetricProfile2027>;
  fallbackRegionId: string;
  laborShare: number;
  incomeRoundUnit: number;
}): StateMetrics[] {
  const { countryId, regions, profiles, fallbackRegionId, laborShare, incomeRoundUnit } = options;
  return regions.map((region) => {
    const id = String(region._id);
    const p = profiles[id] ?? profiles[fallbackRegionId];
    const gdpPerCapita = ((region.gdp ?? 0) * 1_000_000) / Math.max(1, region.population ?? 1);
    const medianIncome =
      Math.round((gdpPerCapita * laborShare) / incomeRoundUnit) * incomeRoundUnit;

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

/**
 * Derive a 23-key per-region MetricPresetBundle directly from typed profiles.
 */
export function buildMetricPresetsFromProfiles(
  profiles: Record<string, RegionMetricProfile2027>
): MetricPresetBundle {
  return Object.fromEntries(
    Object.entries(profiles).map(([regionId, p]) => [
      regionId,
      {
        "governance.debtToGdp": p.debtToGdp,
        "governance.budgetBalance": p.budgetBalance,
        "governance.governmentTransparency": p.governmentTransparency,
        "governance.publicTrust": p.publicTrust,
        "economic.gdpGrowth": p.gdpGrowth,
        "economic.unemploymentRate": p.unemploymentRate,
        "economic.povertyRate": p.povertyRate,
        "economic.laborParticipation": p.laborParticipation,
        "economic.rdIntensity": p.rdIntensity,
        "economic.exportDependency": p.exportDependency,
        "economic.manufacturingCompetitiveness": p.manufacturingCompetitiveness,
        "education.literacyRate": p.literacyRate,
        "education.workforceSkill": p.workforceSkill,
        "healthcare.lifeExpectancy": p.lifeExpectancy,
        "healthcare.physicianRate": p.physicianRate,
        "infrastructure.powerGridReliability": p.powerGridReliability,
        "infrastructure.broadbandAccess": p.broadbandAccess,
        "publicSafety.violentCrimeRate": p.violentCrimeRate,
        "environment.renewableEnergy": p.renewableEnergy,
        "environment.airQuality": p.airQuality,
        "social.incomeInequality": p.incomeInequality,
        "population.urbanizationRate": p.urbanizationRate,
        "mediaInformation.pressFreedom": p.pressFreedom,
      },
    ])
  );
}
