import type { LegislationType, LegislationTypePosition } from "@/lib/db/types/legislation";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
} from "@/lib/seeds/reference/policyOptionHelpers";

function auPositions(domainLabel: string): LegislationTypePosition[] {
  return [
    {
      positionId: "au_chair",
      name: `Chair, House Committee on ${domainLabel}`,
      chamber: "houseOfReps",
    },
    {
      positionId: "au_vice",
      name: `Vice-Chair, House Committee on ${domainLabel}`,
      chamber: "houseOfReps",
    },
  ];
}

function spendingLaw(spec: {
  id: string;
  name: string;
  description: string;
  explanation: string;
  policyDomain: string;
  subCategory: string;
  budgetCategory: string;
  effectMetricCategory: string;
  effectMetricId: string;
  isGrant?: boolean;
  gdpFractions: [number, number, number, number, number];
  labels: [string, string, string, string, string];
  explanations: [string, string, string, string, string];
}): LegislationType {
  return {
    _id: spec.id,
    countryScope: "au",
    name: spec.name,
    description: spec.description,
    explanation: spec.explanation,
    policyDomain: spec.policyDomain,
    subCategory: spec.subCategory,
    budgetCategory: spec.budgetCategory,
    ...(spec.isGrant ? { isGrant: true } : {}),
    nationalOnly: true,
    effectTarget: {
      metricCategoryId: spec.effectMetricCategory,
      metricId: spec.effectMetricId,
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    positions: auPositions(spec.subCategory),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        spec.id,
        [
          {
            name: spec.labels[0],
            explanation: spec.explanations[0],
            stance: "left",
            economic: -5,
            social: 0,
          },
          {
            name: spec.labels[1],
            explanation: spec.explanations[1],
            stance: "left",
            economic: -2,
            social: 0,
          },
          {
            name: spec.labels[2],
            explanation: spec.explanations[2],
            stance: "center",
            economic: 0,
            social: 0,
          },
          {
            name: spec.labels[3],
            explanation: spec.explanations[3],
            stance: "right",
            economic: 2,
            social: 0,
          },
          {
            name: spec.labels[4],
            explanation: spec.explanations[4],
            stance: "right",
            economic: 5,
            social: 0,
          },
        ],
        "economic"
      ),
      spec.gdpFractions
    ),
    source: "seed",
    isPermanent: true,
  };
}

/**
 * Australia's 2027 federal legislative catalog (pairs with `au_income_tax_rate`
 * in `expanded2027Legislation.ts` for 13 statutory levers total).
 */
export const auLegislationTypes: LegislationType[] = [
  {
    _id: "au_company_tax",
    countryScope: "au",
    name: "Company Tax Rates Act",
    description: "Sets the federal domestic corporate income tax rate",
    explanation:
      "Statutory 30% general corporate rate and concessional base-rate entity settings for Australian companies.",
    policyDomain: "tax",
    subCategory: "Business taxation",
    nationalOnly: true,
    effectTarget: {
      metricCategoryId: "economic",
      metricId: "smallBusinessFormation",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.7 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.4 },
    ],
    positions: auPositions("Economics"),
    taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
    policyOptions: taxRateOptions("au_company_tax", [
      {
        rate: 15,
        name: "OECD Floor Company Tax",
        description: "Sharp corporate rate reduction",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 25,
        name: "Unified Base Entity Rate",
        description: "Extend 25% rate across all firms",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 30,
        name: "Headline Company Tax",
        description: "Standard 30% Commonwealth corporate rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 35,
        name: "Resource Rent Surcharge",
        description: "Higher effective tax on large profits",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 40,
        name: "Super Profits Corporate Levy",
        description: "High corporate tax on major firms",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "au_foreign_company_tax",
    countryScope: "au",
    name: "Multinational Enterprise Tax Act",
    description: "Sets the effective tax rate on foreign-owned corporations in Australia",
    explanation:
      "Covers OECD Pillar Two top-up rules and withholding provisions for multinational operations.",
    policyDomain: "tax",
    subCategory: "Business taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "exportDependency", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
    ],
    positions: auPositions("Economics"),
    taxRateChange: { scope: "federal", taxType: "foreignCorporateTax" },
    policyOptions: taxRateOptions("au_foreign_company_tax", [
      {
        rate: 18,
        name: "Foreign Capital Incentive",
        description: "Lower multinational tax rate",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 25,
        name: "Competitive Branch Rate",
        description: "Moderate reduction for foreign firms",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 30,
        name: "Standard Non-Resident Rate",
        description: "Parity with domestic headline rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 36,
        name: "Anti-Avoidance Surcharge",
        description: "Higher levy on offshore-owned profits",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 42,
        name: "Excess Offshore Profit Levy",
        description: "Steep tax on foreign resource firms",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "au_gst_tax",
    countryScope: "au",
    name: "A New Tax System (GST) Act",
    description: "Sets the federal Goods and Services Tax rate distributed to states",
    explanation:
      "Broad-based 10% consumption tax with exemptions for fresh food, health, and education.",
    policyDomain: "tax",
    subCategory: "Consumption taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: -0.6 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: auPositions("Economics"),
    taxRateChange: { scope: "federal", taxType: "salesTax" },
    policyOptions: taxRateOptions("au_gst_tax", [
      {
        rate: 5,
        name: "Halved GST Relief",
        description: "Major consumption tax cut",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 7.5,
        name: "Cost of Living GST Cut",
        description: "Moderate GST rate reduction",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 10,
        name: "Standard 10% GST",
        description: "Established Commonwealth GST rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 12.5,
        name: "Broadened Revenue GST",
        description: "Higher GST rate for state funding",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 15,
        name: "High-Rate Consumption Tax",
        description: "NZ-style 15% GST benchmark",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "au_super_payroll_tax",
    countryScope: "au",
    name: "Medicare Levy and Payroll Benchmark Act",
    description: "Sets the effective federal payroll and Medicare levy contribution rate",
    explanation:
      "Captures federal Medicare levy and aligned employer contribution benchmarks funding universal care.",
    policyDomain: "tax",
    subCategory: "Payroll taxation",
    nationalOnly: true,
    effectTarget: {
      metricCategoryId: "economic",
      metricId: "laborParticipation",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "unemploymentRate", weight: -0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
    ],
    positions: auPositions("Employment"),
    taxRateChange: { scope: "federal", taxType: "payrollTax" },
    policyOptions: taxRateOptions("au_super_payroll_tax", [
      {
        rate: 1,
        name: "Payroll Levy Repeal",
        description: "Minimal federal payroll burden",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 3,
        name: "Reduced Levy Benchmark",
        description: "Lower employment tax wedge",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 5,
        name: "Baseline Federal Payroll Rate",
        description: "Standard effective contribution rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 7.5,
        name: "Expanded Care Levy",
        description: "Higher payroll funding for aged care",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 10,
        name: "Universal Social Insurance Levy",
        description: "Comprehensive payroll contribution",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "au_customs_tariff",
    countryScope: "au",
    name: "Customs Tariff Act",
    description: "Sets the average applied customs tariff on imported goods",
    explanation:
      "Maintains Australia's open trade orientation alongside targeted anti-dumping and supply-chain safeguards.",
    policyDomain: "tax",
    subCategory: "Trade taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "tradeBalance", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
    ],
    positions: auPositions("Trade"),
    taxRateChange: { scope: "federal", taxType: "tariffs" },
    policyOptions: taxRateOptions("au_customs_tariff", [
      {
        rate: 0,
        name: "Zero-Tariff Unilateralism",
        description: "Eliminate nuisance import tariffs",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 1,
        name: "Open Trade Rationalisation",
        description: "Lower residual manufacturing duties",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 2,
        name: "Baseline Customs Schedule",
        description: "Standard 2027 applied average tariff",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 6,
        name: "Strategic Industry Duties",
        description: "Targeted protection on key inputs",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 12,
        name: "Domestic Manufacturing Shield",
        description: "Elevated broad import tariffs",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  spendingLaw({
    id: "au_aukus_defence_funding",
    name: "AUKUS Defence Capability Act",
    description:
      "Sets federal defence funding including nuclear-powered submarines and ADF readiness",
    explanation:
      "Covers Australian Army, Royal Australian Navy, Royal Australian Air Force, and AUKUS Pillar I and II outlays.",
    policyDomain: "defense",
    subCategory: "Defence",
    budgetCategory: "defense",
    effectMetricCategory: "governance",
    effectMetricId: "publicSafetyConfidence",
    gdpFractions: [0.032, 0.027, 0.022, 0.018, 0.014],
    labels: [
      "Accelerated AUKUS Surge",
      "Enhanced Indo-Pacific Posture",
      "Defence Strategic Review Baseline",
      "Staged Acquisition Pacing",
      "Lean Continental Defence",
    ],
    explanations: [
      "Push defence spending past 3% of GDP for rapid capability",
      "Accelerate SSN-AUKUS shipyards and northern bases",
      "Baseline 2027 Commonwealth defence allocation",
      "Stretch procurement timelines to reduce deficits",
      "Trim expeditionary commitments and cap growth",
    ],
  }),
  spendingLaw({
    id: "au_medicare_funding",
    name: "Medicare and PBS Strengthening Act",
    description:
      "Sets federal funding for Medicare, bulk billing, public hospitals, and PBS medicines",
    explanation:
      "Core pillar of Australia's universal health system covering GP access, specialist care, and drug subsidies.",
    policyDomain: "healthcare",
    subCategory: "Health",
    budgetCategory: "healthcare",
    effectMetricCategory: "healthcare",
    effectMetricId: "affordabilityIndex",
    gdpFractions: [0.088, 0.078, 0.068, 0.056, 0.044],
    labels: [
      "Universal Dental and Medicare",
      "Expanded Bulk-Billing Incentive",
      "Medicare Baseline",
      "Means-Tested Rebate Reform",
      "Private Health Shift",
    ],
    explanations: [
      "Integrate universal dental and mental health into Medicare",
      "Boost GP bulk-billing incentives and hospital grants",
      "Baseline 2027 Commonwealth health allocation",
      "Tighten high-income rebates and co-payments",
      "Shift larger share of outpatient care to private insurers",
    ],
  }),
  spendingLaw({
    id: "au_higher_ed_schools_funding",
    name: "Better and Fairer Schools and Universities Act",
    description:
      "Sets federal funding for public schools, TAFE vocational skills, and universities",
    explanation:
      "Funds the Schooling Resource Standard, fee-free TAFE places, HECS-HELP support, and research councils.",
    policyDomain: "education",
    subCategory: "Education",
    budgetCategory: "education",
    effectMetricCategory: "education",
    effectMetricId: "workforceSkill",
    gdpFractions: [0.06, 0.052, 0.045, 0.036, 0.028],
    labels: [
      "Full Free TAFE and Tertiary Reform",
      "100% SRS School Funding",
      "Commonwealth Education Baseline",
      "Targeted Skills Prioritisation",
      "Education Spending Restraint",
    ],
    explanations: [
      "Dramatically cut student debt and expand public campuses",
      "Lift federal school share and vocational places",
      "Baseline 2027 Commonwealth education outlay",
      "Focus funding on high-demand engineering and health degrees",
      "Trim university block grants and cap indexation",
    ],
  }),
  spendingLaw({
    id: "au_age_pension_ndis",
    name: "Age Pension, JobSeeker, and NDIS Sustainability Act",
    description:
      "Sets federal outlays for the Age Pension, NDIS disability care, aged care, and income support",
    explanation:
      "Largest Commonwealth budget line covering pensions, JobSeeker, Family Tax Benefit, and NDIS growth.",
    policyDomain: "social",
    subCategory: "Social Welfare",
    budgetCategory: "socialSecurity",
    effectMetricCategory: "economic",
    effectMetricId: "povertyRate",
    gdpFractions: [0.132, 0.118, 0.105, 0.09, 0.075],
    labels: [
      "Expanded Universal Safety Net",
      "Higher JobSeeker and Aged Care",
      "Commonwealth Welfare Baseline",
      "NDIS Growth Cap Reform",
      "Targeted Safety Net Consolidation",
    ],
    explanations: [
      "Major lift in base welfare rates and public care staffing",
      "Increase rent assistance and residential aged care pay",
      "Baseline 2027 social security and NDIS outlay",
      "Slow NDIS growth and tighten eligibility reviews",
      "Reduce middle-income family benefits and cap indexing",
    ],
  }),
  spendingLaw({
    id: "au_nation_building_infra",
    name: "Nation Building Rail and Grid Infrastructure Act",
    description:
      "Sets federal infrastructure investment for transport, water, housing, and electricity transmission",
    explanation:
      "Funds Rewiring the Nation grid upgrades, inland rail, urban transit, and Housing Australia supply targets.",
    policyDomain: "infrastructure",
    subCategory: "Infrastructure",
    budgetCategory: "infrastructure",
    effectMetricCategory: "infrastructure",
    effectMetricId: "publicTransit",
    gdpFractions: [0.048, 0.04, 0.032, 0.023, 0.015],
    labels: [
      "Accelerated Grid and Rail Surge",
      "Expanded Housing and Transit Fund",
      "Commonwealth Infrastructure Baseline",
      "Co-Funded State Delivery",
      "Infrastructure Pipeline Pause",
    ],
    explanations: [
      "Major public buildout of renewables transmission and rail",
      "Boost Housing Australia and urban metro projects",
      "Baseline 2027 Commonwealth infrastructure spending",
      "Shift project risk and capital to state PPPs",
      "Defer non-urgent transport works for budget repair",
    ],
  }),
  spendingLaw({
    id: "au_commonwealth_administration",
    name: "Future Made in Australia and Administration Act",
    description:
      "Sets federal administration, clean-energy industrial incentives, and critical-minerals support",
    explanation:
      "Covers federal public service, CSIRO research, and production tax credits for green hydrogen and critical minerals.",
    policyDomain: "governance",
    subCategory: "Administration",
    budgetCategory: "other",
    effectMetricCategory: "environment",
    effectMetricId: "renewableEnergy",
    gdpFractions: [0.058, 0.05, 0.042, 0.033, 0.024],
    labels: [
      "Clean Energy Industrial Surge",
      "Expanded Critical Minerals Credits",
      "Commonwealth Admin Baseline",
      "Public Service Efficiency Reform",
      "Minimal Federal Intervention",
    ],
    explanations: [
      "Large public co-investment in solar, batteries, and refining",
      "Broaden green industry credits and CSIRO funding",
      "Baseline 2027 Commonwealth admin and industry outlay",
      "Trim consultancy spend and phase out industry grants",
      "Eliminate subsidies in favour of market signals",
    ],
  }),
  spendingLaw({
    id: "au_gst_state_grants",
    name: "Federal Financial Relations Grants Act",
    description:
      "Sets Commonwealth general-purpose and equalization grants to states and territories",
    explanation:
      "Horizontal fiscal equalization transfers administered via the Commonwealth Grants Commission.",
    policyDomain: "economic",
    subCategory: "Federalism",
    budgetCategory: "stateGrants",
    isGrant: true,
    effectMetricCategory: "governance",
    effectMetricId: "publicTrust",
    gdpFractions: [0.06, 0.052, 0.045, 0.036, 0.028],
    labels: [
      "Expanded State Equalisation",
      "Higher Regional Grant Floor",
      "Commonwealth Grants Baseline",
      "Productivity-Linked Transfers",
      "State Self-Funding Shift",
    ],
    explanations: [
      "Significantly boost equalization support to smaller states",
      "Protect state hospital and transport grant floors",
      "Baseline 2027 federal transfer pool",
      "Condition extra funds on housing and planning reforms",
      "Reduce Commonwealth grants to curb federal outlays",
    ],
  }),
];
