import type { LegislationPolicyOption, LegislationType } from "@/lib/db/types/legislation";
import { policyOptions } from "@/lib/seeds/reference/policyOptionHelpers";

/**
 * 2027 Republic of Turkey policy laws (continuity calibration).
 *
 * All entries are gated to `2027` in `LEGISLATION_ERA` so 1953/1979/1991/2019
 * presets remain completely unchanged. Uses Turkey's unicameral 600-seat
 * Grand National Assembly (`milletMeclisi`).
 */
function trPositions2027(committee: string) {
  return [
    {
      positionId: "tr_chair",
      name: `Chair, TBMM Committee on ${committee}`,
      chamber: "milletMeclisi" as const,
    },
    {
      positionId: "tr_vice",
      name: `Vice-Chair, TBMM Committee on ${committee}`,
      chamber: "milletMeclisi" as const,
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

interface TrLaw2027Spec {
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

const SPECS: readonly TrLaw2027Spec[] = [
  {
    id: "tr_2027_inflation_stabilization",
    name: "Medium-Term Disinflation Program",
    description: "Sets statutory fiscal discipline and price-stability rules for the republic",
    explanation:
      "Anchors Turkey's multi-year disinflation plan through primary-balance caps, credit-growth ceilings, and spending restraint.",
    policyDomain: "economic",
    subCategory: "Macroeconomic stabilization",
    committee: "Planning and Budget",
    effects: [
      { metricCategoryId: "economic", metricId: "investorConfidence", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: 0.3 },
      { metricCategoryId: "economic", metricId: "productivityGrowth", weight: -0.2 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Strict Fiscal Anchor",
      "Enhanced Disinflation Rules",
      "Current Medium-Term Program",
      "Flexible Credit Guidance",
      "Expansionary Growth Mandate",
    ],
    optionExplanations: [
      "Binding primary-surplus rule and tight credit caps across state banks.",
      "Quarterly fiscal milestones with coordinated treasury and central bank ceilings.",
      "Existing multi-year medium-term disinflation framework.",
      "Relax credit ceilings for strategic exporters and SMEs.",
      "Prioritize rapid credit-fueled output growth over strict fiscal caps.",
    ],
  },
  {
    id: "tr_2027_defense_localization",
    name: "Domestic Defense Industry Act",
    description: "Sets public funding for domestic aerospace, UAV, naval, and radar production",
    explanation:
      "Funds Turkey's indigenous defense ecosystem across UCAVs, air defense, corvettes, armored vehicles, and fighter modernization.",
    policyDomain: "defense",
    subCategory: "Defense procurement",
    committee: "National Defense",
    budgetCategory: "defense",
    gdpCostFractions: [0.008, 0.005, 0.0025, 0.001, 0],
    effects: [
      { metricCategoryId: "governance", metricId: "militaryReadiness", weight: 0.6 },
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.3 },
      { metricCategoryId: "economic", metricId: "rdIntensity", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Full Strategic Autonomy Drive",
      "Expanded Indigenous Procurement",
      "Baseline SSB Modernization",
      "Selective Import Partnerships",
      "Minimal Domestic Subsidy",
    ],
    optionExplanations: [
      "Major multi-year investment across domestic air, naval, and missile lines.",
      "Accelerated domestic production targets with export financing.",
      "Steady modernization through existing defense industry funds.",
      "Favor licensed co-production with allied suppliers.",
      "Restrict state grants and rely on open commercial tenders.",
    ],
  },
  {
    id: "tr_2027_earthquake_resilience",
    name: "Urban Seismic Retrofit Act",
    description: "Funds earthquake-resistant reconstruction and urban transformation nationwide",
    explanation:
      "Supports seismic reinforcement of housing, schools, hospitals, and transport links across the North Anatolian and East Anatolian fault zones.",
    policyDomain: "infrastructure",
    subCategory: "Disaster resilience",
    committee: "Public Works",
    budgetCategory: "infrastructure",
    gdpCostFractions: [0.009, 0.006, 0.003, 0.001, 0],
    effects: [
      { metricCategoryId: "infrastructure", metricId: "roadCondition", weight: 0.4 },
      { metricCategoryId: "social", metricId: "housingSupplyGrowth", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "publicTrust", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.4 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "National Seismic Mobilization",
      "Accelerated Urban Renewal",
      "Targeted Fault-Zone Program",
      "Municipal Cost-Sharing",
      "Private Insurance Only",
    ],
    optionExplanations: [
      "Mandatory state-financed retrofits for all high-risk urban districts.",
      "Expanded grants and zero-interest loans for building reinforcement.",
      "Focused reconstruction in priority metropolitan and eastern provinces.",
      "Require owners and municipalities to cover half of retrofit costs.",
      "Phase out direct subsidies in favor of mandatory catastrophe insurance.",
    ],
  },
  {
    id: "tr_2027_energy_hub_act",
    name: "Energy Corridor and Transition Act",
    description: "Sets investment in domestic gas, nuclear, solar, wind, and grid corridors",
    explanation:
      "Balances Black Sea natural gas development, nuclear baseload capacity, wind and solar expansion, and cross-border pipeline transit.",
    policyDomain: "environment",
    subCategory: "Energy security",
    committee: "Energy and Natural Resources",
    budgetCategory: "infrastructure",
    gdpCostFractions: [0.007, 0.0045, 0.002, 0.0005, 0],
    effects: [
      { metricCategoryId: "environment", metricId: "renewableEnergy", weight: 0.5 },
      { metricCategoryId: "environment", metricId: "energyTransitionProgress", weight: 0.4 },
      { metricCategoryId: "infrastructure", metricId: "powerGridReliability", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Green Hub Acceleration",
      "Balanced Domestic Capacity",
      "Current Energy Roadmap",
      "Private Utility Tenders",
      "Market-Only Energy Policy",
    ],
    optionExplanations: [
      "Large-scale storage, transmission, and renewable buildout nationwide.",
      "Co-fund grid modernization alongside nuclear and domestic gas.",
      "Maintain existing renewable auctions and transit infrastructure.",
      "Shift new generation financing to private concessions.",
      "Remove state energy investment subsidies and feed-in guarantees.",
    ],
  },
  {
    id: "tr_2027_industrial_corridor",
    name: "High-Tech Industrial Zones Act",
    description: "Funds export manufacturing corridors, EV/battery hubs, and logistics links",
    explanation:
      "Expands organized industrial zones linking Marmara, Aegean, and Central Anatolia to ports, freight rail, and European supply chains.",
    policyDomain: "economic",
    subCategory: "Industrial policy",
    committee: "Industry and Trade",
    budgetCategory: "economic",
    gdpCostFractions: [0.006, 0.0035, 0.0015, 0.0005, 0],
    effects: [
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "exportDependency", weight: 0.3 },
      { metricCategoryId: "economic", metricId: "productivityGrowth", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.25 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "National Champions Program",
      "Export Corridor Expansion",
      "Current Incentive Zones",
      "Simplified Tax Relief",
      "No Targeted Subsidies",
    ],
    optionExplanations: [
      "Direct capital grants for EV, battery, semiconductor, and rail plants.",
      "Land and port infrastructure support for high-value exporters.",
      "Keep existing regional investment incentive tiers.",
      "Replace sector grants with uniform depreciation allowances.",
      "End targeted industrial zone subsidies.",
    ],
  },
  {
    id: "tr_2027_digital_sovereignty",
    name: "Digital Economy and AI Governance Act",
    description: "Regulates cloud localization, data protection, and artificial intelligence",
    explanation:
      "Sets data-residency requirements, cybersecurity obligations for essential services, and transparency rules for commercial AI systems.",
    policyDomain: "technology",
    subCategory: "Digital governance",
    committee: "Digital Affairs",
    effects: [
      { metricCategoryId: "governance", metricId: "governmentTransparency", weight: 0.4 },
      { metricCategoryId: "infrastructure", metricId: "broadbandAccess", weight: 0.3 },
      { metricCategoryId: "economic", metricId: "regulatoryBurden", weight: -0.3 },
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: -0.2 },
    ],
    optionNames: [
      "Strict Data Localization",
      "Coordinated AI Oversight",
      "Current Digital Code",
      "Light-Touch Compliance",
      "Open Cloud Framework",
    ],
    optionExplanations: [
      "Mandate domestic hosting for all financial, telecom, and public data.",
      "Risk-tiered AI testing and annual security audits for major platforms.",
      "Existing personal data and e-government regulations.",
      "Streamlined compliance focused on breach disclosure.",
      "Minimize localization barriers to attract global cloud investment.",
    ],
  },
  {
    id: "tr_2027_central_bank_mandate",
    name: "TCMB Institutional Independence Act",
    description: "Defines statutory autonomy and mandate rules for the Central Bank",
    explanation:
      "Governs appointment terms, inflation-target accountability, and operational autonomy of the Central Bank of the Republic of Turkey.",
    policyDomain: "governance",
    subCategory: "Monetary institutions",
    committee: "Planning and Budget",
    effects: [
      { metricCategoryId: "economic", metricId: "investorConfidence", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "governmentTransparency", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "publicTrust", weight: 0.3 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: 0.2 },
    ],
    optionNames: [
      "Entrenched Full Autonomy",
      "Strengthened MPC Charter",
      "Current Statutory Mandate",
      "Joint Policy Coordination",
      "Executive Rate Guidance",
    ],
    optionExplanations: [
      "Fixed non-renewable terms and strict bar on early governor removal.",
      "Transparent inflation-miss letters and independent MPC appointments.",
      "Existing statutory price-stability framework.",
      "Regular treasury-bank coordination committees on credit targets.",
      "Grant the executive broader directive authority over monetary policy.",
    ],
  },
  {
    id: "tr_2027_social_housing_program",
    name: "Affordable Social Housing Expansion",
    description: "Sets funding for public housing construction for low- and middle-income families",
    explanation:
      "Expands mass housing delivery, rent-to-own subsidies, and metropolitan infill construction to ease urban affordability pressure.",
    policyDomain: "housing",
    subCategory: "Affordable housing",
    committee: "Environment and Urbanization",
    budgetCategory: "socialSecurity",
    gdpCostFractions: [0.006, 0.004, 0.002, 0.0005, 0],
    effects: [
      { metricCategoryId: "social", metricId: "housingSupplyGrowth", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "povertyRate", weight: -0.3 },
      { metricCategoryId: "social", metricId: "socialCohesion", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Universal Public Housing Drive",
      "Expanded TOKI Construction",
      "Baseline Social Housing",
      "Private-Public Co-Investment",
      "Market-Led Housing Supply",
    ],
    optionExplanations: [
      "Fund large-scale rent-controlled apartments across every major city.",
      "Increase subsidized homeownership units for first-time buyers.",
      "Maintain ongoing annual public housing build targets.",
      "Use public land leases to incentivize private affordable units.",
      "Limit direct state construction to emergency relief.",
    ],
  },
];

export const trLegislation2027: LegislationType[] = SPECS.map((spec) => {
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
    countryScope: "tr",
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
    positions: trPositions2027(spec.committee),
    policyOptions: spec.gdpCostFractions
      ? withExplicitGdpCosts(baseOptions, spec.gdpCostFractions)
      : baseOptions,
    source: "seed",
    isPermanent: true,
  };
});

export default trLegislation2027;
