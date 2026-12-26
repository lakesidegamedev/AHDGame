/**
 * Germany region metrics for the 1999 world: anchored on 2019 regional
 * structure with sourced 1999 national changes (Red-Green coalition, euro
 * launch, Berlin capital move, Aufbau Ost convergence, pre-Energiewende).
 */
import { projectMetricOverlay } from "@/lib/seeds/rules/projectMetricOverlay";
import { deMetricPresets2019, type MetricPresetBundle } from "./deMetricPresets";

export const DE_METRIC_PRESETS_1999_SOURCES = [
  "IMF WEO Oct 2026: Germany general govt gross debt 60.3% of GDP (1999)",
  "World Bank WDI / UN WPP 1999: median age 38.7, urban 80.1%, pop 82.1M",
  "Barro-Lee 2013 v2.2 (2000, pop 25+): avg schooling 10.51 yrs, tertiary 19.7%, secondary 53.7%",
  "World Bank WDI / UN IGME 1999: infant mortality 4.5 per 1,000 live births",
  "UNODC via WDI 1999: homicide rate 1.62 per 100k",
  "WHO/WDI 2000 proxy: health expenditure 9.76% of GDP; 1999 beds 92/10k, physicians 32.1/10k",
  "WPB 2000: incarceration 85 per 100k",
] as const;

export const deMetricPresets1999: MetricPresetBundle = projectMetricOverlay(deMetricPresets2019, {
  set: { "governance.debtToGdp": 60.3 },
  scale: {
    "economic.rdIntensity": 0.78,
    "economic.propertyValueIndex": 0.62,
    "economic.commercialValueIndex": 0.64,
    "economic.exportDependency": 0.72,
  },
  shift: {
    "economic.laborParticipation": -6,
    "economic.matchingFriction": 2.8,
    "economic.tradeBalance": -5.2,
    "economic.productivityGrowth": 0.3,
    "economic.manufacturingCompetitiveness": -4,
    "economic.regulatoryBurden": 6,
    "economic.economicFreedom": -4,
    "education.highSchoolGradRate": -4,
    "education.universityEnrollment": -16,
    "education.apprenticeshipRate": 0.8,
    "healthcare.mentalHealthAccess": -12,
    "healthcare.socialCareQuality": -8,
    "healthcare.elderCareQuality": -8,
    "infrastructure.transportEfficiency": -5,
    "environment.naturalDisasterPreparedness": -10,
    "environment.nuclearSafety": -6,
    "environment.energyTransitionProgress": -38,
    "social.housingAffordability": -10,
    "social.workLifeBalance": -5,
    "social.foreignWorkerIntegration": -10,
    "social.genderEquality": -14,
    "social.housingSupplyGrowth": 0.5,
    "governance.roboticsAdoption": -32,
    "governance.militaryReadiness": 8,
    "population.demographicDecline": -12,
    "mediaInformation.stateMediaControl": 2,
  },
  regionShift: {
    BB: { "economic.manufacturingCompetitiveness": -10, "economic.matchingFriction": 2.5 },
    MV: { "economic.manufacturingCompetitiveness": -12, "economic.matchingFriction": 3.0 },
    SN: { "economic.manufacturingCompetitiveness": -8, "economic.matchingFriction": 2.0 },
    ST: { "economic.manufacturingCompetitiveness": -11, "economic.matchingFriction": 2.8 },
    TH: { "economic.manufacturingCompetitiveness": -9, "economic.matchingFriction": 2.2 },
    BE: { "economic.propertyValueIndex": -12, "social.housingAffordability": -6 },
  },
});
