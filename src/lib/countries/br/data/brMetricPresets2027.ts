import { projectMetricOverlay } from "@/lib/seeds/rules/projectMetricOverlay";
import { brMetricPresets2019, type MetricPresetBundle } from "./brMetricPresets";

/**
 * Brazil's 2027 root-metric overlay — continuity calibration from the 2019
 * calibration moved by the observed 2022-2026 direction: still a high-inequality,
 * commodity-rich federation, with higher debt, deeper renewables/hydro share,
 * more urban housing pressure and slightly wider education attainment.
 */
export const BR_METRIC_PRESETS_2027_SOURCES = [
  "IMF World Economic Outlook, October 2026: general government gross debt 99.3% of GDP in 2027",
  "IBGE Censo Demografico 2022: urbanisation and university attainment higher than 2019 estimates",
  "ANEEL matriz eletrica: hydro/wind/solar share above 80% of generation",
  "TSE 2022 election baseline: polarised electorate and high compulsory turnout",
] as const;

export const brMetricPresets2027: MetricPresetBundle = projectMetricOverlay(brMetricPresets2019, {
  set: { "governance.debtToGdp": 99.3 },
  scale: {
    "economic.propertyValueIndex": 1.06,
    "economic.commercialValueIndex": 1.05,
  },
  shift: {
    "economic.laborParticipation": 1.0,
    "economic.productivityGrowth": 0.4,
    "economic.rdIntensity": 0.1,
    "economic.manufacturingCompetitiveness": 2,
    "economic.exportDependency": 2,
    "education.highSchoolGradRate": 3,
    "education.universityEnrollment": 4,
    "healthcare.uninsuredRate": -1,
    "healthcare.elderCareQuality": 3,
    "infrastructure.transportEfficiency": 2,
    "publicSafety.knifeCrimeRate": -0.8,
    "environment.energyTransitionProgress": 6,
    "environment.nuclearSafety": 4,
    "social.childPoverty": -2,
    "social.housingAffordability": 3,
    "social.foreignWorkerIntegration": 2,
    "social.genderEquality": 2,
    "population.demographicDecline": 5,
    "mediaInformation.stateMediaControl": -2,
  },
  regionShift: {
    NORTE: { "education.highSchoolGradRate": 2 },
    NORDESTE: { "social.childPoverty": -2 },
    CENTRO_OESTE: { "economic.foodSecurity": 2 },
    SUDESTE: { "economic.rdIntensity": 0.2 },
    SUL: { "education.apprenticeshipRate": 0.5 },
  },
});
