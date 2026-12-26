/**
 * Brazil region metrics for the 1999 world: anchored on 2019 regional
 * structure with sourced 1999 national changes (post-Real-Plan stabilization,
 * 1999 currency float crisis, pre-Bolsa-Familia poverty and education levels).
 */
import { projectMetricOverlay } from "@/lib/seeds/rules/projectMetricOverlay";
import { brMetricPresets2019, type MetricPresetBundle } from "./brMetricPresets";

export const BR_METRIC_PRESETS_1999_SOURCES = [
  "IMF WEO Oct 2026: Brazil gross debt unavailable before 2000; 2000 proxy 62.2% of GDP",
  "World Bank WDI / UN WPP 1999: median age 23.9 (vs 32+ in 2019), urban 80.6%",
  "Barro-Lee 2013 v2.2 (2000, pop 25+): avg schooling 5.78 yrs, tertiary 7.3%, secondary 25.7%",
  "World Bank WDI / UN IGME 1999: infant mortality 31.1 per 1,000 live births",
  "UNODC via WDI 1999: homicide rate 25.0 per 100k",
  "WHO/WDI 2000 proxy (series starts 2000): health expenditure 8.33% of GDP, hospital beds 28.1/10k",
  "WHO/WDI 1999: physicians 13.8 per 10k; WPB 2000: incarceration 132 per 100k",
] as const;

export const brMetricPresets1999: MetricPresetBundle = projectMetricOverlay(brMetricPresets2019, {
  set: { "governance.debtToGdp": 62.2 },
  scale: {
    "economic.rdIntensity": 0.75,
    "economic.propertyValueIndex": 0.65,
    "economic.commercialValueIndex": 0.68,
    "economic.exportDependency": 0.62,
  },
  shift: {
    "economic.laborParticipation": -2,
    "economic.matchingFriction": 2.2,
    "economic.tradeBalance": -1.5,
    "economic.productivityGrowth": -0.5,
    "economic.manufacturingCompetitiveness": 6,
    "economic.regulatoryBurden": 4,
    "economic.economicFreedom": -6,
    "education.highSchoolGradRate": -18,
    "education.universityEnrollment": -12,
    "education.academicPressure": -4,
    "healthcare.uninsuredRate": 4,
    "healthcare.affordabilityIndex": -10,
    "healthcare.mentalHealthAccess": -16,
    "healthcare.socialCareQuality": -14,
    "healthcare.elderCareQuality": -10,
    "infrastructure.transportEfficiency": -6,
    "environment.naturalDisasterPreparedness": -10,
    "environment.energyTransitionProgress": -18,
    "social.childPoverty": 12,
    "social.housingAffordability": -10,
    "social.genderEquality": -12,
    "governance.roboticsAdoption": -18,
    "governance.civilLiberties": -4,
    "population.demographicDecline": -16,
    "mediaInformation.stateMediaControl": 5,
  },
  regionShift: {
    SUDESTE: { "economic.manufacturingCompetitiveness": 4, "economic.propertyValueIndex": -10 },
    NORDESTE: { "social.childPoverty": 4, "education.highSchoolGradRate": -4 },
    NORTE: { "social.childPoverty": 3, "infrastructure.transportEfficiency": -4 },
  },
});
