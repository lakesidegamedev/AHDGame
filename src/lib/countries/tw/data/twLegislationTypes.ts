import type { LegislationType, LegislationTypePosition } from "@/lib/db/types/legislation";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
} from "@/lib/seeds/reference/policyOptionHelpers";

function twPositions(domainLabel: string): LegislationTypePosition[] {
  return [
    {
      positionId: "tw_chair",
      name: `Chair, Legislative Yuan Committee on ${domainLabel}`,
      chamber: "legislativeYuan",
    },
    {
      positionId: "tw_vice",
      name: `Vice-Chair, Legislative Yuan Committee on ${domainLabel}`,
      chamber: "legislativeYuan",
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
    countryScope: "tw",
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
    positions: twPositions(spec.subCategory),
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
 * Taiwan's 2027 Legislative Yuan catalog (pairs with `tw_income_tax_rate`
 * in `expanded2027Legislation.ts` for 13 statutory levers total).
 */
export const twLegislationTypes: LegislationType[] = [
  {
    _id: "tw_corporate_income_tax",
    countryScope: "tw",
    name: "Profit-Seeking Enterprise Income Tax Act",
    description: "Sets the headline corporate income tax rate for Taiwanese enterprises",
    explanation:
      "Standard 20% corporate rate complemented by Statute for Industrial Innovation R&D tax credits.",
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
    positions: twPositions("Finance"),
    taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
    policyOptions: taxRateOptions("tw_corporate_income_tax", [
      {
        rate: 12,
        name: "High-Tech Tax Cut Act",
        description: "Deep corporate tax reduction",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 16,
        name: "Industrial Competitiveness Cut",
        description: "Lower rate for domestic reinvestment",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 20,
        name: "Standard 20% Enterprise Tax",
        description: "Baseline 2027 corporate rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 24,
        name: "Resilience Revenue Surcharge",
        description: "Higher rate to fund defense and care",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 28,
        name: "Super-Profit Enterprise Levy",
        description: "Elevated corporate rate on large firms",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "tw_foreign_corporate_tax",
    countryScope: "tw",
    name: "Foreign Enterprise Branch Tax Act",
    description: "Sets the effective tax rate on foreign-owned corporations in Taiwan",
    explanation:
      "Tax regime for multinational semiconductor supply-chain, cloud, and financial firms in Taiwan.",
    policyDomain: "tax",
    subCategory: "Business taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "exportDependency", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
    ],
    positions: twPositions("Finance"),
    taxRateChange: { scope: "federal", taxType: "foreignCorporateTax" },
    policyOptions: taxRateOptions("tw_foreign_corporate_tax", [
      {
        rate: 12,
        name: "Supply-Chain Hub Incentive",
        description: "Sharp foreign tax concession",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 16,
        name: "Inbound R&D Branch Relief",
        description: "Lower rate for foreign R&D centres",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 20,
        name: "Aligned 20% Corporate Rate",
        description: "Parity with domestic corporate schedule",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 25,
        name: "Non-Resident Surcharge",
        description: "Higher rate on foreign branch profits",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 30,
        name: "Elevated Foreign Profit Levy",
        description: "High levy on overseas subsidiaries",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "tw_business_vat_tax",
    countryScope: "tw",
    name: "Value-Added and Non-Value-Added Business Tax Act",
    description: "Sets Taiwan's national business VAT rate on goods and services",
    explanation:
      "Taiwan's low 5% uniform-invoice VAT system anchors consumption taxation with high compliance.",
    policyDomain: "tax",
    subCategory: "Consumption taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: -0.6 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: twPositions("Finance"),
    taxRateChange: { scope: "federal", taxType: "salesTax" },
    policyOptions: taxRateOptions("tw_business_vat_tax", [
      {
        rate: 2,
        name: "Minimal Business Tax",
        description: "Deep indirect tax cut",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 3.5,
        name: "Household Relief VAT",
        description: "Lower consumption levy",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 5,
        name: "Standard 5% Business VAT",
        description: "Established statutory Taiwan VAT rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 7.5,
        name: "Long-Term Care VAT Expansion",
        description: "Moderate hike funding social care",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 10,
        name: "Expanded Revenue VAT",
        description: "Regional-peer 10% consumption tax",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "tw_labor_insurance_payroll",
    countryScope: "tw",
    name: "Labor and Health Insurance Contribution Act",
    description: "Sets the effective national payroll contribution for labor and health insurance",
    explanation:
      "Payroll contributions supporting Taiwan's Labor Insurance and National Health Insurance pools.",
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
    positions: twPositions("Social Welfare"),
    taxRateChange: { scope: "federal", taxType: "payrollTax" },
    policyOptions: taxRateOptions("tw_labor_insurance_payroll", [
      {
        rate: 3,
        name: "Employer Payroll Relief",
        description: "Substantial cut in payroll charges",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 5,
        name: "SME Contribution Discount",
        description: "Lower statutory insurance levy",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 7,
        name: "Insurance Baseline Rate",
        description: "Standard 2027 effective contribution",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 9.5,
        name: "Pension Solvency Hike",
        description: "Higher payroll rate securing Labor Fund",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 12,
        name: "Comprehensive Care Contribution",
        description: "Broad-based health and pension funding",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "tw_customs_tariff",
    countryScope: "tw",
    name: "Customs Act",
    description: "Sets the average applied customs tariff on imported goods",
    explanation:
      "Open trade schedule tailored to Taiwan's export-oriented semiconductor and precision-machinery economy.",
    policyDomain: "tax",
    subCategory: "Trade taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "tradeBalance", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
    ],
    positions: twPositions("Economics"),
    taxRateChange: { scope: "federal", taxType: "tariffs" },
    policyOptions: taxRateOptions("tw_customs_tariff", [
      {
        rate: 0.5,
        name: "Zero-Input Tariff Act",
        description: "Near-free import access for inputs",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 1.5,
        name: "Trade Liberalisation Cut",
        description: "Modest customs tariff reduction",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 2.5,
        name: "Baseline Customs Rate",
        description: "Standard 2027 applied average tariff",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 5.5,
        name: "Targeted Resilience Duties",
        description: "Selective duties shielding key goods",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 10,
        name: "Defensive Customs Wall",
        description: "Higher broad import tariff protection",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  spendingLaw({
    id: "tw_self_reliant_defense",
    name: "Self-Reliant Defense and Asymmetric Deterrence Act",
    description:
      "Sets defense funding for indigenous submarines, missiles, fighters, and reserve readiness",
    explanation:
      "Supports ROC Army, Navy, and Air Force modernization, domestic Hai Kun submarines, and asymmetric deterrence.",
    policyDomain: "defense",
    subCategory: "Defence",
    budgetCategory: "defense",
    effectMetricCategory: "governance",
    effectMetricId: "publicSafetyConfidence",
    gdpFractions: [0.04, 0.033, 0.026, 0.021, 0.017],
    labels: [
      "Whole-of-Society Defense Surge",
      "Accelerated Asymmetric Buildout",
      "Defense Budget Baseline",
      "Phased Procurement Budget",
      "Restrained Defense Cap",
    ],
    explanations: [
      "Rapidly lift defense spending toward 4% of GDP",
      "Fast-track missiles, drones, and indigenous submarines",
      "Baseline 2027 defense outlay",
      "Smooth major arms procurement across longer windows",
      "Cap defense growth to preserve fiscal headroom",
    ],
  }),
  spendingLaw({
    id: "tw_nhi_health_funding",
    name: "National Health Insurance Sustainability Act",
    description:
      "Sets central funding for Taiwan's universal NHI system, hospitals, and long-term care",
    explanation:
      "Underpins Taiwan's single-payer National Health Insurance and expanding Long-Term Care 3.0 network.",
    policyDomain: "healthcare",
    subCategory: "Health",
    budgetCategory: "healthcare",
    effectMetricCategory: "healthcare",
    effectMetricId: "affordabilityIndex",
    gdpFractions: [0.058, 0.05, 0.042, 0.034, 0.026],
    labels: [
      "Expanded Long-Term Care 3.0",
      "Stronger NHI Nurse and Drug Fund",
      "NHI Central Baseline",
      "Co-Payment Rationalisation",
      "Tight Fiscal Health Cap",
    ],
    explanations: [
      "Large boost to nurse pay, cancer drugs, and elder care",
      "Strengthen hospital reimbursements and rural access",
      "Baseline 2027 central healthcare appropriation",
      "Introduce modest co-payments for frequent visits",
      "Hold central NHI transfers flat in real terms",
    ],
  }),
  spendingLaw({
    id: "tw_education_talent_funding",
    name: "Education and Semiconductor Talent Act",
    description:
      "Sets central funding for schools, universities, tuition relief, and engineering talent",
    explanation:
      "Supports K-12 schooling, private-university tuition subsidies, and joint chip-talent academies.",
    policyDomain: "education",
    subCategory: "Education",
    budgetCategory: "education",
    effectMetricCategory: "education",
    effectMetricId: "workforceSkill",
    gdpFractions: [0.05, 0.043, 0.036, 0.028, 0.021],
    labels: [
      "Free Tertiary and AI Talent Push",
      "Expanded Tuition Subsidy Act",
      "Education Baseline",
      "Targeted STEM Allocation",
      "Education Budget Restraint",
    ],
    explanations: [
      "Full public-private tuition parity and R&D talent surge",
      "Boost scholarships and technical-college labs",
      "Baseline 2027 central education budget",
      "Concentrate funds on semiconductors and medicine",
      "Reduce central grants for non-core campuses",
    ],
  }),
  spendingLaw({
    id: "tw_social_safety_net",
    name: "Social Safety Net and Labor Insurance Support Act",
    description:
      "Sets central subsidies for Labor Insurance, childcare, housing, and elderly welfare",
    explanation:
      "Covers annual treasury injections to stabilize Labor Insurance alongside childcare and social-housing support.",
    policyDomain: "social",
    subCategory: "Social Welfare",
    budgetCategory: "socialSecurity",
    effectMetricCategory: "economic",
    effectMetricId: "povertyRate",
    gdpFractions: [0.092, 0.08, 0.068, 0.054, 0.042],
    labels: [
      "Major Labor Fund Guarantee",
      "Expanded Childcare and Housing",
      "Social Welfare Baseline",
      "Targeted Transfer Review",
      "Fiscal Restraint Reform",
    ],
    explanations: [
      "Significantly boost Labor Insurance backstop and allowances",
      "Expand social housing and young-family stipends",
      "Baseline 2027 welfare and pension support outlay",
      "Focus benefits tightly on low-income households",
      "Limit treasury injections to statutory minimums",
    ],
  }),
  spendingLaw({
    id: "tw_forward_looking_infra",
    name: "Forward-Looking Grid and Infrastructure Act",
    description: "Sets central capex for power-grid resilience, rail, water, and offshore wind",
    explanation:
      "Strengthens Taipower grid resilience, semiconductor water supply, urban MRT lines, and renewable storage.",
    policyDomain: "infrastructure",
    subCategory: "Infrastructure",
    budgetCategory: "infrastructure",
    effectMetricCategory: "infrastructure",
    effectMetricId: "powerGridReliability",
    gdpFractions: [0.036, 0.03, 0.024, 0.017, 0.011],
    labels: [
      "Resilient Grid and Wind Surge",
      "Expanded MRT and Water Capex",
      "Forward-Looking Baseline",
      "Targeted Maintenance Plan",
      "Capex Consolidation",
    ],
    explanations: [
      "Major investment in storage, subsea cables, and resilience",
      "Expand regional rail and industrial water recycling",
      "Baseline 2027 infrastructure outlay",
      "Prioritize grid reliability over new transit extensions",
      "Trim capital projects to lower central borrowing",
    ],
  }),
  spendingLaw({
    id: "tw_executive_yuan_admin",
    name: "Statute for Industrial Innovation and Administration",
    description:
      "Sets Executive Yuan operating outlays and semiconductor R&D innovation incentives",
    explanation:
      "Covers central ministries, digital resilience, foreign service, and next-gen semiconductor policy grants.",
    policyDomain: "governance",
    subCategory: "Administration",
    budgetCategory: "other",
    effectMetricCategory: "economic",
    effectMetricId: "rdIntensity",
    gdpFractions: [0.04, 0.034, 0.028, 0.021, 0.015],
    labels: [
      "Expanded Innovation and R&D Fund",
      "Enhanced Digital Resilience",
      "Executive Yuan Baseline",
      "Agency Streamlining Reform",
      "Lean Central Administration",
    ],
    explanations: [
      "Broaden direct grants for leading-edge fabs and photonics",
      "Boost cyber defense and digital public services",
      "Baseline 2027 central administration outlay",
      "Consolidate offices and trim discretionary programs",
      "Cut central subsidies and operating expenditure",
    ],
  }),
  spendingLaw({
    id: "tw_local_tax_allocation",
    name: "Act Governing Allocation of Government Revenues",
    description: "Sets central equalization transfers to municipalities and counties",
    explanation:
      "Distributes shared tax revenues and general grants across Taipei, Taichung, Kaohsiung, and eastern counties.",
    policyDomain: "economic",
    subCategory: "Local Finance",
    budgetCategory: "stateGrants",
    isGrant: true,
    effectMetricCategory: "governance",
    effectMetricId: "publicTrust",
    gdpFractions: [0.028, 0.023, 0.018, 0.013, 0.009],
    labels: [
      "Expanded Municipal Devolution",
      "Enhanced Regional County Grants",
      "Local Allocation Baseline",
      "Performance-Linked Transfers",
      "Centralized Fiscal Retention",
    ],
    explanations: [
      "Transfer significantly larger share of VAT and income tax",
      "Boost support for eastern counties and offshore islands",
      "Baseline 2027 central-to-local grant pool",
      "Tie extra grants to infrastructure delivery milestones",
      "Retain more revenue centrally for defense and grid",
    ],
  }),
];
