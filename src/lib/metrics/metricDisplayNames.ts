import { METRIC_NAMES as CANONICAL_METRIC_NAMES } from "@/lib/constants/metricDefinitions";

/** Single source of truth for plain-English metric labels across policy and legislation UIs. */
export const METRIC_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  // Economy
  unemploymentRate: "Unemployment",
  medianIncome: "Median Income",
  gdpGrowth: "GDP Growth",
  povertyRate: "Poverty Rate",
  costOfLiving: "Cost of Living",
  smallBusinessFormation: "Small Business Formation",
  industrialPolicyExecution: "Industrial Policy",

  // Education
  highSchoolGradRate: "High School Graduation",
  testPerformance: "Test Scores",
  educationSpending: "Education Spending",
  literacyRate: "Literacy Rate",
  workforceSkill: "Workforce Skills",
  universityEnrollment: "University Enrollment",
  gcseAttainment: "GCSE Attainment",
  apprenticeshipRate: "Apprenticeships",

  // Healthcare
  uninsuredRate: "Uninsured Rate",
  affordabilityIndex: "Healthcare Costs",
  physicianRate: "Physicians",
  lifeExpectancy: "Life Expectancy",
  preventableMortality: "Preventable Mortality",
  publicHealthPreparedness: "Health Readiness",
  nhsWaitingTime: "NHS Waiting Time",
  socialCareQuality: "Social Care",
  mentalHealthAccess: "Mental Health Access",

  // Infrastructure & housing
  roadCondition: "Road Condition",
  broadbandAccess: "Broadband Access",
  publicTransit: "Public Transit",
  waterQuality: "Water Quality",
  powerGridReliability: "Power Grid",
  infrastructureInvestmentGap: "Infrastructure Gap",
  housingAffordability: "Housing Pressure",

  // Public safety & justice
  crimeRate: "Crime Rate",
  violentCrimeRate: "Violent Crime",
  policePerCapita: "Police per Capita",
  incarcerationRate: "Incarceration Rate",
  recidivismRate: "Recidivism",
  emergencyResponse: "Emergency Response",
  publicSafetyConfidence: "Safety Confidence",
  antiSocialBehaviourRate: "Anti-Social Behaviour",
  knifeCrimeRate: "Knife Crime",

  // Environment & energy
  airQuality: "Air Quality",
  renewableEnergy: "Renewable Energy",
  carbonEmissions: "Carbon Emissions",
  recyclingRate: "Recycling Rate",
  climateResilience: "Climate Readiness",
  protectedLand: "Protected Land",

  // Society & demography
  socialMobility: "Social Mobility",
  incomeInequality: "Income Inequality",
  homelessnessRate: "Homelessness",
  foodInsecurity: "Food Insecurity",
  childPoverty: "Child Poverty",
  civicParticipation: "Civic Engagement",
  socialCohesion: "Social Cohesion",
  populationGrowth: "Population Growth",
  urbanizationRate: "Urbanization",
  medianAge: "Median Age",
  migrationRate: "Migration Rate",

  // Governance, rights & media
  governmentTransparency: "Transparency",
  budgetBalance: "Budget Balance",
  corruptionIndex: "Corruption",
  voterTurnout: "Voter Turnout",
  publicTrust: "Public Trust",
  civilLiberties: "Civil Liberties",
  nationalPride: "National Pride",
  militaryReadiness: "Military Readiness",
  stateMediaControl: "State Media Control",
  economicFreedom: "Economic Freedom",
  regulatoryBurden: "Regulatory Burden",
  firearmRights: "Firearm Rights",
  borderSecurity: "Border Security",
  mediaPolarization: "Media Polarization",
  disinformationRisk: "Disinformation Risk",
  pressFreedom: "Press Freedom",
  socialMediaSentiment: "Social Sentiment",
  newsTrust: "News Trust",
  bbcTrust: "BBC Trust",
  devolutionSatisfaction: "Devolution Approval",
};

/** Resolve a plain-English label for a metric id, falling back to canonical definitions. */
export function getMetricDisplayLabel(metricId: string): string {
  return METRIC_DISPLAY_NAMES[metricId] ?? CANONICAL_METRIC_NAMES[metricId] ?? metricId;
}
