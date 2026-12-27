import type { LegislationPolicyOption, LegislationType } from "@/lib/db/types/legislation";
import { policyOptions } from "@/lib/seeds/reference/policyOptionHelpers";

/**
 * 2027 Italian Republic policy laws (continuity calibration).
 *
 * All entries are gated to `2027` in `LEGISLATION_ERA` so 1953/1979/1991/2019
 * presets remain completely unchanged. Uses the Chamber of Deputies key
 * (`cameraDeputati`) without modifying Italy's parliament size config.
 */
function itPositions2027(committee: string) {
  return [
    {
      positionId: "it_chair",
      name: `Chair, Chamber Committee on ${committee}`,
      chamber: "cameraDeputati" as const,
    },
    {
      positionId: "it_vice",
      name: `Vice-Chair, Chamber Committee on ${committee}`,
      chamber: "cameraDeputati" as const,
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

interface ItLaw2027Spec {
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

const SPECS: readonly ItLaw2027Spec[] = [
  {
    id: "it_2027_pnrr_infrastructure",
    name: "PNRR Recovery and Rail Plan",
    description: "Funds high-speed rail, port upgrades, and Mezzogiorno public infrastructure",
    explanation:
      "Governs Italy's national recovery investment pipeline across freight rail, southern connectivity, municipal broadband, and bridge renewal.",
    policyDomain: "infrastructure",
    subCategory: "Public investment",
    committee: "Transport and Infrastructure",
    budgetCategory: "infrastructure",
    gdpCostFractions: [0.009, 0.006, 0.003, 0.001, 0],
    effects: [
      { metricCategoryId: "infrastructure", metricId: "roadCondition", weight: 0.5 },
      { metricCategoryId: "infrastructure", metricId: "publicTransit", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "productivityGrowth", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Expanded National Recovery Plan",
      "Accelerated Mezzogiorno Works",
      "Baseline PNRR Delivery",
      "Strict Audit Pacing",
      "Capital Spending Freeze",
    ],
    optionExplanations: [
      "Top up expiring recovery tranches with national co-financing.",
      "Prioritize southern rail, ports, and water-network completion.",
      "Execute existing EU recovery milestones on schedule.",
      "Trim low-return projects to protect fiscal headroom.",
      "Freeze new national capital commitments outside maintenance.",
    ],
  },
  {
    id: "it_2027_eu_fiscal_pact",
    name: "EU Fiscal Pact Consolidation Rule",
    description: "Sets medium-term primary-surplus and net-expenditure limits for Italy",
    explanation:
      "Implements Italy's multi-year debt-reduction path under the reformed EU Stability and Growth Pact.",
    policyDomain: "economic",
    subCategory: "Fiscal governance",
    committee: "Budget and Treasury",
    effects: [
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "investorConfidence", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "productivityGrowth", weight: -0.25 },
      { metricCategoryId: "social", metricId: "socialCohesion", weight: -0.2 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Accelerated Debt Reduction",
      "Binding Primary Surplus Rule",
      "Current EU Fiscal Path",
      "Flexible Investment Clause",
      "Suspend Fiscal Limits",
    ],
    optionExplanations: [
      "Target steep annual deficit cuts to lower borrowing spreads quickly.",
      "Enforce annual net-expenditure ceilings across all ministries.",
      "Follow the baseline seven-year European adjustment trajectory.",
      "Exclude defense and green capital spending from annual caps.",
      "Prioritize domestic stimulus over European fiscal benchmarks.",
    ],
  },
  {
    id: "it_2027_transition_5_0",
    name: "Transition 5.0 Industrial Act",
    description: "Funds digital automation and clean-energy upgrades for Italian industry",
    explanation:
      "Provides tax credits and capital support for SMEs and exporters modernizing factories across Lombardy, Veneto, Piedmont, and Emilia-Romagna.",
    policyDomain: "economic",
    subCategory: "Industrial policy",
    committee: "Productive Activities",
    budgetCategory: "other",
    gdpCostFractions: [0.006, 0.004, 0.002, 0.0005, 0],
    effects: [
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "rdIntensity", weight: 0.4 },
      { metricCategoryId: "environment", metricId: "energyTransitionProgress", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.25 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Full Industry 5.0 Package",
      "Expanded SME Tax Credits",
      "Baseline Transition 5.0",
      "Targeted Export Credit Only",
      "End Industrial Credits",
    ],
    optionExplanations: [
      "Broad automation, robotics, and solar-self-generation credits.",
      "Higher credit tiers for mid-sized northern and southern plants.",
      "Maintain current energy-efficiency-linked industrial credits.",
      "Restrict incentives to high-tech exporting manufacturers.",
      "Phase out sector-specific industrial modernization credits.",
    ],
  },
  {
    id: "it_2027_differentiated_autonomy",
    name: "Differentiated Regional Autonomy Reform",
    description: "Sets the scope of fiscal and administrative powers devolved to regions",
    explanation:
      "Defines how ordinary-statute regions may negotiate added authority over education, transport, energy, and healthcare delivery.",
    policyDomain: "governance",
    subCategory: "Regional devolution",
    committee: "Constitutional Affairs",
    effects: [
      { metricCategoryId: "governance", metricId: "governmentTransparency", weight: 0.3 },
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.25 },
      { metricCategoryId: "social", metricId: "socialCohesion", weight: -0.35 },
      { metricCategoryId: "social", metricId: "incomeInequality", weight: 0.25 },
    ],
    optionNames: [
      "Strong National Equalization",
      "Guarded Service Standards",
      "Balanced Devolution Framework",
      "Broad Regional Compacts",
      "Full Fiscal Federalism",
    ],
    optionExplanations: [
      "Keep core funding and standards strictly centralized in Rome.",
      "Allow limited autonomy only after binding minimum-service guarantees.",
      "Current constitutional framework with negotiated regional accords.",
      "Expand regional control over transport, energy, and local education.",
      "Transfer wide tax retention and regulatory powers to regions.",
    ],
  },
  {
    id: "it_2027_demographic_support",
    name: "National Family and Birthrate Act",
    description: "Sets universal child allowance, childcare, and parental-leave spending",
    explanation:
      "Addresses Italy's severe demographic aging and low fertility through direct household support and expanded public nurseries.",
    policyDomain: "social",
    subCategory: "Demographic policy",
    committee: "Social Affairs",
    budgetCategory: "socialSecurity",
    gdpCostFractions: [0.008, 0.005, 0.0025, 0.001, 0],
    effects: [
      { metricCategoryId: "population", metricId: "populationGrowth", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "laborParticipation", weight: 0.4 },
      { metricCategoryId: "social", metricId: "socialCohesion", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
    ],
    optionNames: [
      "Universal Family Guarantee",
      "Expanded Nursery and Allowance",
      "Current Assegno Unico",
      "Means-Tested Support Only",
      "Minimal Cash Allowances",
    ],
    optionExplanations: [
      "Free public childcare plus doubled universal monthly child benefits.",
      "Higher second-child bonuses and extended paid parental leave.",
      "Maintain the existing unified family allowance program.",
      "Concentrate benefits strictly on lower-income households.",
      "Reduce family allowance expenditure to narrow deficits.",
    ],
  },
  {
    id: "it_2027_energy_security",
    name: "Mediterranean Energy Security Act",
    description: "Funds LNG terminals, southern renewables, and North-South transmission",
    explanation:
      "Diversifies Italian gas supply through Mediterranean routes while scaling solar, wind, and battery interconnection from South to North.",
    policyDomain: "environment",
    subCategory: "Energy security",
    committee: "Environment and Energy",
    budgetCategory: "infrastructure",
    gdpCostFractions: [0.007, 0.0045, 0.002, 0.0005, 0],
    effects: [
      { metricCategoryId: "environment", metricId: "renewableEnergy", weight: 0.5 },
      { metricCategoryId: "infrastructure", metricId: "powerGridReliability", weight: 0.4 },
      { metricCategoryId: "environment", metricId: "energyTransitionProgress", weight: 0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Full Renewables and Grid Drive",
      "Southern Interconnection Plan",
      "Current Energy Mix Strategy",
      "LNG-Weighted Security Plan",
      "Market-Led Energy Buildout",
    ],
    optionExplanations: [
      "Fast-track offshore wind, storage, and high-voltage grid spines.",
      "Pair southern renewables with expanded transmission to Milan.",
      "Balanced LNG diversification and steady renewable permitting.",
      "Prioritize LNG terminal capacity and long-term supply contracts.",
      "Leave new energy investments to commercial utilities.",
    ],
  },
  {
    id: "it_2027_building_efficiency",
    name: "Targeted Building Retrofit Program",
    description: "Replaces open-ended Superbonus credits with capped green-home grants",
    explanation:
      "Supports energy efficiency and seismic upgrades in older Italian apartment stock while preventing uncontrolled fiscal overruns.",
    policyDomain: "housing",
    subCategory: "Energy efficiency",
    committee: "Environment and Housing",
    budgetCategory: "infrastructure",
    gdpCostFractions: [0.006, 0.0035, 0.0015, 0.0005, 0],
    effects: [
      { metricCategoryId: "environment", metricId: "carbonEmissions", weight: -0.4 },
      { metricCategoryId: "social", metricId: "housingSupplyGrowth", weight: 0.25 },
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: 0.2 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    optionNames: [
      "Public Retrofit Charter",
      "Income-Tiered Home Credits",
      "Capped Ecobonus Framework",
      "Narrow Low-Income Grants",
      "Phase Out Building Credits",
    ],
    optionExplanations: [
      "Direct state-funded insulation and heat-pump upgrades across old stock.",
      "Generous capped credits targeted at middle- and low-income owners.",
      "Maintain modest capped annual retrofit tax deductions.",
      "Limit public aid strictly to energy-poor households.",
      "End national home-renovation tax credits.",
    ],
  },
  {
    id: "it_2027_ai_digital_code",
    name: "Italian AI and Digital Identity Act",
    description: "Aligns domestic AI governance, cloud services, and public digital ID",
    explanation:
      "Implements EU AI transparency safeguards while expanding Italy's unified digital identity and e-government service portal.",
    policyDomain: "technology",
    subCategory: "Digital governance",
    committee: "Innovation and Transport",
    effects: [
      { metricCategoryId: "governance", metricId: "governmentTransparency", weight: 0.4 },
      { metricCategoryId: "infrastructure", metricId: "broadbandAccess", weight: 0.3 },
      { metricCategoryId: "economic", metricId: "regulatoryBurden", weight: -0.25 },
      { metricCategoryId: "economic", metricId: "rdIntensity", weight: 0.2 },
    ],
    optionNames: [
      "Strict AI Licensing Regime",
      "Harmonized EU AI Safeguards",
      "Current Digital Code",
      "Streamlined SME Exemptions",
      "Light-Touch Digital Charter",
    ],
    optionExplanations: [
      "Pre-market review and strict public liability for high-risk AI tools.",
      "Align oversight with EU standards while accelerating public digital ID.",
      "Baseline national data and public-service digitalization rules.",
      "Exempt small startups from routine compliance audits.",
      "Minimize domestic AI mandates beyond core privacy law.",
    ],
  },
];

export const itLegislation2027: LegislationType[] = SPECS.map((spec) => {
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
    countryScope: "it",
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
    positions: itPositions2027(spec.committee),
    policyOptions: spec.gdpCostFractions
      ? withExplicitGdpCosts(baseOptions, spec.gdpCostFractions)
      : baseOptions,
    source: "seed",
    isPermanent: true,
  };
});

export default itLegislation2027;
