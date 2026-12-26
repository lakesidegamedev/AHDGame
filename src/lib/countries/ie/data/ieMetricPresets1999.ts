/**
 * Ireland region metrics for the 1999 world: anchored on 2019 regional
 * structure with sourced 1999 national changes (Celtic Tiger boom, euro
 * launch, debt falling to 46.6% GDP, rising housing costs from lower base).
 */
import { projectMetricOverlay } from "@/lib/seeds/rules/projectMetricOverlay";
import { ieMetricPresets2019, type MetricPresetBundle } from "./ieMetricPresets";

export const IE_METRIC_PRESETS_1999_SOURCES = [
  "IMF WEO Oct 2026: Ireland general govt gross debt 46.6% of GDP (1999; euro book money from 1 Jan 1999)",
  "World Bank WDI / UN WPP 1999: median age 31.3, urban 58.9%, pop 3.75M",
  "Barro-Lee 2013 v2.2 (2000, pop 25+): avg schooling 10.84 yrs, tertiary 25.2%, secondary 46.8%",
  "World Bank WDI / UN IGME 1999: infant mortality 6.1 per 1,000 live births",
  "UNODC via WDI 1999: homicide rate 1.01 per 100k",
  "WHO/WDI 2000 proxy: health expenditure 5.9% of GDP; 1999 beds 47/10k (pre-2000 break), physicians 22.6/10k",
  "WPB 2000: incarceration 77 per 100k",
] as const;

export const ieMetricPresets1999: MetricPresetBundle = projectMetricOverlay(ieMetricPresets2019, {
  set: { "governance.debtToGdp": 46.6 },
  scale: {
    "economic.rdIntensity": 0.72,
    "economic.propertyValueIndex": 0.68,
    "economic.commercialValueIndex": 0.7,
    "economic.exportDependency": 0.8,
  },
  shift: {
    "economic.laborParticipation": -5,
    "economic.matchingFriction": 1.8,
    "economic.tradeBalance": -2.5,
    "economic.productivityGrowth": 1.2,
    "economic.manufacturingCompetitiveness": -8,
    "economic.regulatoryBurden": 8,
    "economic.economicFreedom": -6,
    "education.highSchoolGradRate": -8,
    "education.universityEnrollment": -18,
    "healthcare.uninsuredRate": 4,
    "healthcare.affordabilityIndex": -6,
    "healthcare.mentalHealthAccess": -18,
    "healthcare.socialCareQuality": -10,
    "healthcare.elderCareQuality": -8,
    "infrastructure.transportEfficiency": -10,
    "environment.naturalDisasterPreparedness": -14,
    "environment.energyTransitionProgress": -30,
    "social.childPoverty": 6,
    "social.housingAffordability": -24,
    "social.foreignWorkerIntegration": -14,
    "social.genderEquality": -18,
    "social.housingSupplyGrowth": 1.5,
    "governance.roboticsAdoption": -28,
    "governance.civilLiberties": -12,
    "population.demographicDecline": -8,
    "mediaInformation.stateMediaControl": 6,
  },
  regionShift: {
    DUB: { "social.housingAffordability": -6, "economic.propertyValueIndex": -8 },
    COR: { "economic.propertyValueIndex": -5 },
    DON: { "infrastructure.transportEfficiency": -4, "social.childPoverty": 3 },
  },
});
