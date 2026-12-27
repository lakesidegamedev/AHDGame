import type { LegislationPolicyOption, LegislationType } from "@/lib/db/types/legislation";
import { policyOptions } from "@/lib/seeds/reference/policyOptionHelpers";

/**
 * 2027 independent Ukraine policy laws (wartime continuity calibration).
 *
 * All entries are gated to `2027` in `LEGISLATION_ERA` so 1953/1979 Ukrainian
 * SSR (`uaLegislationTypes`) remain completely untouched. Uses the unicameral
 * 450-seat Verkhovna Rada (`verkhovnaRada`).
 */
function ukrPositions2027(committee: string) {
  return [
    {
      positionId: "ukr_chair",
      name: `Chair, Rada Committee on ${committee}`,
      chamber: "verkhovnaRada" as const,
    },
    {
      positionId: "ukr_vice",
      name: `Vice-Chair, Rada Committee on ${committee}`,
      chamber: "verkhovnaRada" as const,
    },
  ];
}

function withExplicitGdpCosts(
  options: LegislationPolicyOption[],
  fractions: readonly number[]
): LegislationPolicyOption[] {
  return options.map((opt, idx) => ({
    ...opt,
    ...(fractions[idx] !== undefined && { gdpCostFraction: fractions[idx] }),
  }));
}

interface UkrLaw2027Spec {
  id: string;
  name: string;
  description: string;
  explanation: string;
  policyDomain: string;
  subCategory: string;
  committee: string;
  budgetCategory?: string;
  gdpCostFractions?: readonly [number, number, number, number, number];
  effects: NonNullable<LegislationType["effectTargetsWeighted"]>;
  optionNames: readonly [string, string, string, string, string];
  optionExplanations: readonly [string, string, string, string, string];
}

const SPECS: readonly UkrLaw2027Spec[] = [
  {
    id: "ukr_2027_martial_mobilization",
    name: "Force Rotation and Mobilization Act",
    description: "Sets wartime recruitment, training, and brigade rotation commitments",
    explanation:
      "Balances Armed Forces of Ukraine manpower readiness, digital conscription registries, training quality, and domestic labor-force stability.",
    policyDomain: "defense",
    subCategory: "Manpower and readiness",
    committee: "National Security and Defense",
    budgetCategory: "defense",
    gdpCostFractions: [0.02, 0.012, 0.006, 0.003, 0.001],
    effects: [
      { metricCategoryId: "governance", metricId: "militaryReadiness", weight: 0.7 },
      { metricCategoryId: "economic", metricId: "laborParticipation", weight: -0.3 },
      { metricCategoryId: "social", metricId: "socialCohesion", weight: -0.2 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.4 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Full Mobilization Expansion",
      "Enhanced Rotation and Training",
      "Current Continuity Readiness",
      "Selective Contract Reserve",
      "Demobilization Transition",
    ],
    optionExplanations: [
      "Maximize brigade staffing and training centers with full state backing.",
      "Fund predictable frontline rotation and expanded NCO academies.",
      "Maintain current wartime recruitment and reserve support.",
      "Shift toward higher-paid voluntary contract units with wider exemptions.",
      "Begin phased demobilization tied to ceasefire conditions.",
    ],
  },
  {
    id: "ukr_2027_drone_localization",
    name: "Drone and Munitions Localization Act",
    description: "Funds domestic UAV, electronic warfare, missile, and shell factories",
    explanation:
      "Scales Ukraine's distributed defense-tech base across FPV drones, long-range strike UAVs, EW kits, and artillery ammunition.",
    policyDomain: "defense",
    subCategory: "Defense industry",
    committee: "National Security and Defense",
    budgetCategory: "defense",
    gdpCostFractions: [0.018, 0.012, 0.006, 0.0025, 0.0005],
    effects: [
      { metricCategoryId: "governance", metricId: "militaryReadiness", weight: 0.6 },
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "rdIntensity", weight: 0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Total Defense-Tech Mobilization",
      "Multi-Year Procurement Contracts",
      "Baseline Domestic Production",
      "Joint-Venture Co-Production",
      "Import-Heavy Procurement",
    ],
    optionExplanations: [
      "Massive state orders for domestic drones, missiles, and shells.",
      "Lock in multi-year contracts to expand private defense startups.",
      "Continue steady wartime domestic defense purchasing.",
      "Prioritize co-production plants with European defense firms.",
      "Rely primarily on foreign-supplied equipment and aid.",
    ],
  },
  {
    id: "ukr_2027_grid_decentralization",
    name: "Energy Grid Decentralization Act",
    description: "Funds distributed gas turbines, solar storage, and fortified substations",
    explanation:
      "Rebuilds and hardens Ukraine's electricity and district-heating system against strikes by dispersing generation across communities.",
    policyDomain: "infrastructure",
    subCategory: "Energy resilience",
    committee: "Energy and Housing Utilities",
    budgetCategory: "infrastructure",
    gdpCostFractions: [0.014, 0.009, 0.0045, 0.0015, 0],
    effects: [
      { metricCategoryId: "infrastructure", metricId: "powerGridReliability", weight: 0.6 },
      { metricCategoryId: "environment", metricId: "renewableEnergy", weight: 0.35 },
      { metricCategoryId: "social", metricId: "socialCohesion", weight: 0.25 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "National Distributed Grid Drive",
      "Fortified Municipal Power Plan",
      "Baseline Grid Restoration",
      "Private IPP Incentives",
      "Emergency Repair Only",
    ],
    optionExplanations: [
      "Deploy gas peakers, batteries, and fortified shelters in every oblast.",
      "Co-finance hospital, water, and heating backup generation.",
      "Keep emergency repair and phased decentralization funded.",
      "Use tariff guarantees to attract private renewable builders.",
      "Limit outlays to repairing damaged high-voltage lines.",
    ],
  },
  {
    id: "ukr_2027_eu_judicial_reform",
    name: "EU Accession Rule-of-Law Package",
    description: "Sets judicial vetting, procurement transparency, and anti-corruption rules",
    explanation:
      "Advances Ukraine's EU integration benchmarks through independent courts, transparent defense and reconstruction tenders, and strengthened oversight bodies.",
    policyDomain: "governance",
    subCategory: "European integration",
    committee: "Legal Policy",
    effects: [
      { metricCategoryId: "governance", metricId: "governmentTransparency", weight: 0.6 },
      { metricCategoryId: "governance", metricId: "corruptionIndex", weight: -0.5 },
      { metricCategoryId: "economic", metricId: "investorConfidence", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "publicTrust", weight: 0.3 },
    ],
    optionNames: [
      "Full Independent Oversight",
      "Accelerated EU Benchmarks",
      "Current Reform Track",
      "Phased Administrative Review",
      "Minimal Wartime Changes",
    ],
    optionExplanations: [
      "Enforce open asset tracking, judicial vetting, and fully public tenders.",
      "Expand specialized anti-corruption courts and procurement audits.",
      "Continue scheduled EU screening reforms.",
      "Delay complex institutional overhauls during martial law.",
      "Pause non-essential legal changes until reconstruction begins.",
    ],
  },
  {
    id: "ukr_2027_reconstruction_fund",
    name: "Sovereign Reconstruction Fund Act",
    description: "Funds bridge, rail, school, and housing rebuilding in liberated regions",
    explanation:
      "Coordinates domestic capital and partner-backed recovery tranches to rebuild damaged cities, logistics links, and civilian infrastructure.",
    policyDomain: "infrastructure",
    subCategory: "Post-war reconstruction",
    committee: "Regional Development",
    budgetCategory: "infrastructure",
    gdpCostFractions: [0.015, 0.01, 0.005, 0.002, 0],
    effects: [
      { metricCategoryId: "infrastructure", metricId: "roadCondition", weight: 0.5 },
      { metricCategoryId: "social", metricId: "housingSupplyGrowth", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "productivityGrowth", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.4 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Build Back Faster Charter",
      "Regional Recovery Corridors",
      "Baseline Rapid Repair",
      "External Grant Matching",
      "Essential Transit Only",
    ],
    optionExplanations: [
      "Fund comprehensive rebuilding of housing, rail, and ports.",
      "Concentrate capital on western export corridors and Dnipro bridges.",
      "Sustain rapid repair of critical civic infrastructure.",
      "Cap domestic outlays to match confirmed donor disbursements.",
      "Fund only emergency roads and utility restoration.",
    ],
  },
  {
    id: "ukr_2027_veteran_reintegration",
    name: "Veteran Support and Rehabilitation Act",
    description: "Funds prosthetics, mental health care, housing grants, and retraining",
    explanation:
      "Expands national rehabilitation hospitals, vocational programs, and small-business grants for returning service members and displaced families.",
    policyDomain: "social",
    subCategory: "Veterans and welfare",
    committee: "Social Policy",
    budgetCategory: "socialSecurity",
    gdpCostFractions: [0.01, 0.0065, 0.0035, 0.0015, 0],
    effects: [
      { metricCategoryId: "social", metricId: "socialCohesion", weight: 0.5 },
      { metricCategoryId: "healthcare", metricId: "affordabilityIndex", weight: 0.3 },
      { metricCategoryId: "economic", metricId: "laborParticipation", weight: 0.25 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
    ],
    optionNames: [
      "Comprehensive Veterans Charter",
      "Expanded Rehab and Housing",
      "Current Veteran Benefits",
      "Targeted Disability Support",
      "Minimal Cash Stipends",
    ],
    optionExplanations: [
      "Universal rehab clinics, housing vouchers, and business seed grants.",
      "Scale mental health centers and tuition waivers nationwide.",
      "Maintain existing wartime service and family support.",
      "Focus funding on acute medical rehabilitation cases.",
      "Hold payouts at baseline statutory minimums.",
    ],
  },
  {
    id: "ukr_2027_war_risk_insurance",
    name: "War-Risk Investment Insurance Act",
    description: "Provides state-backed political and war-risk insurance for investors",
    explanation:
      "Backstops domestic manufacturers, grain exporters, and foreign investors operating under elevated wartime security risk.",
    policyDomain: "economic",
    subCategory: "Financial resilience",
    committee: "Finance and Tax Policy",
    budgetCategory: "other",
    gdpCostFractions: [0.006, 0.0035, 0.0015, 0.0005, 0],
    effects: [
      { metricCategoryId: "economic", metricId: "investorConfidence", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.35 },
      { metricCategoryId: "economic", metricId: "exportDependency", weight: 0.25 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.25 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Full Sovereign Guarantee Pool",
      "Expanded Exporter Coverage",
      "Baseline War-Risk Facility",
      "Multilateral Reinsurance Only",
      "Commercial Market Only",
    ],
    optionExplanations: [
      "Cover property and transit risk for domestic and foreign factories.",
      "Guarantee Black Sea grain ships and industrial exporters.",
      "Maintain existing modest state-backed insurance reserve.",
      "Rely on international development-bank guarantee lines.",
      "Suspend sovereign war-risk underwriting.",
    ],
  },
  {
    id: "ukr_2027_cyber_defense_shield",
    name: "National Cyber Defense Shield Act",
    description: "Funds cyber defense of banks, telecoms, power grids, and registries",
    explanation:
      "Strengthens Ukraine's active cyber defense teams, zero-trust public registries, and satellite backup communications.",
    policyDomain: "defense",
    subCategory: "Cyber security",
    committee: "Digital Transformation",
    budgetCategory: "defense",
    gdpCostFractions: [0.005, 0.003, 0.0015, 0.0005, 0],
    effects: [
      { metricCategoryId: "infrastructure", metricId: "powerGridReliability", weight: 0.4 },
      { metricCategoryId: "infrastructure", metricId: "broadbandAccess", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "publicTrust", weight: 0.25 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.2 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Integrated Cyber Command",
      "Mandatory Critical Audits",
      "Baseline Cyber Shield",
      "Voluntary Threat Sharing",
      "Minimal State Cyber Unit",
    ],
    optionExplanations: [
      "Full-time cyber defense teams embedded across banks and grids.",
      "Require continuous penetration testing for essential operators.",
      "Maintain current CERT-UA and registry hardening funding.",
      "Focus on advisory bulletins and public-private coordination.",
      "Restrict funding to core government network monitoring.",
    ],
  },
];

export const ukrLegislation2027: LegislationType[] = SPECS.map((spec) => {
  const baseOptions = policyOptions(
    spec.id,
    [
      {
        name: spec.optionNames[0],
        explanation: spec.optionExplanations[0],
        stance: "left",
        economic: -3,
        social: 0,
      },
      {
        name: spec.optionNames[1],
        explanation: spec.optionExplanations[1],
        stance: "left",
        economic: -1,
        social: 0,
      },
      {
        name: spec.optionNames[2],
        explanation: spec.optionExplanations[2],
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        name: spec.optionNames[3],
        explanation: spec.optionExplanations[3],
        stance: "right",
        economic: 1,
        social: 0,
      },
      {
        name: spec.optionNames[4],
        explanation: spec.optionExplanations[4],
        stance: "right",
        economic: 3,
        social: 0,
      },
    ],
    "economic"
  );

  return {
    _id: spec.id,
    countryScope: "ukr",
    name: spec.name,
    description: spec.description,
    explanation: spec.explanation,
    policyDomain: spec.policyDomain,
    subCategory: spec.subCategory,
    ...(spec.budgetCategory !== undefined && { budgetCategory: spec.budgetCategory }),
    nationalOnly: true,
    effectTarget: {
      metricCategoryId: spec.effects[0].metricCategoryId,
      metricId: spec.effects[0].metricId,
      scope: "national",
    },
    effectTargetsWeighted: spec.effects,
    positions: ukrPositions2027(spec.committee),
    policyOptions: spec.gdpCostFractions
      ? withExplicitGdpCosts(baseOptions, spec.gdpCostFractions)
      : baseOptions,
    source: "seed",
    isPermanent: true,
  };
});

export default ukrLegislation2027;
