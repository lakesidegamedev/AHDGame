import type { LegislationType, LegislationTypePosition } from "@/lib/db/types/legislation";
import { taxRateOptions } from "@/lib/seeds/reference/policyOptionHelpers";

interface ExpandedIncomeTaxSpec {
  scope: NonNullable<LegislationType["countryScope"]>;
  id: string;
  name: string;
  chamber: LegislationTypePosition["chamber"];
  chamberLabel: string;
  description: string;
  standardRate: number;
}

const EXPANDED_INCOME_TAX_SPECS: readonly ExpandedIncomeTaxSpec[] = [
  {
    scope: "in",
    id: "in_income_tax_rate",
    name: "Income Tax Act",
    chamber: "lokSabha",
    chamberLabel: "Lok Sabha",
    description: "India's union personal income tax schedule set by the Finance Act.",
    standardRate: 30,
  },
  {
    scope: "au",
    id: "au_income_tax_rate",
    name: "Income Tax Assessment Act",
    chamber: "houseOfReps",
    chamberLabel: "House of Representatives",
    description: "Australia's federal progressive personal income tax rates.",
    standardRate: 32,
  },
  {
    scope: "kr",
    id: "kr_income_tax_rate",
    name: "Income Tax Act",
    chamber: "nationalAssembly",
    chamberLabel: "National Assembly",
    description: "South Korea's national progressive income tax brackets.",
    standardRate: 35,
  },
  {
    scope: "tw",
    id: "tw_income_tax_rate",
    name: "Income Tax Act",
    chamber: "legislativeYuan",
    chamberLabel: "Legislative Yuan",
    description: "Taiwan's consolidated personal income tax schedule.",
    standardRate: 28,
  },
  {
    scope: "sa",
    id: "sa_income_tax_rate",
    name: "Direct Tax Decree",
    chamber: "majlisAlShura",
    chamberLabel: "Majlis al-Shura",
    description: "Saudi Arabia's direct income and corporate levy framework.",
    standardRate: 20,
  },
  {
    scope: "ir",
    id: "ir_income_tax_rate",
    name: "Direct Taxation Act",
    chamber: "majlis",
    chamberLabel: "Majlis",
    description: "Iran's statutory direct income tax schedule.",
    standardRate: 25,
  },
  {
    scope: "mx",
    id: "mx_income_tax_rate",
    name: "Ley del Impuesto sobre la Renta",
    chamber: "chamberOfDeputies",
    chamberLabel: "Chamber of Deputies",
    description: "Mexico's federal personal income tax rate schedule.",
    standardRate: 30,
  },
  {
    scope: "za",
    id: "za_income_tax_rate",
    name: "Income Tax Act",
    chamber: "nationalAssembly",
    chamberLabel: "National Assembly",
    description: "South Africa's national progressive personal income tax brackets.",
    standardRate: 35,
  },
  {
    scope: "ar",
    id: "ar_income_tax_rate",
    name: "Ley de Impuesto a las Ganancias",
    chamber: "arDeputy",
    chamberLabel: "Chamber of Deputies",
    description: "Argentina's federal personal income tax rate schedule.",
    standardRate: 18,
  },
];

function buildIncomeTaxLaw(spec: ExpandedIncomeTaxSpec): LegislationType {
  return {
    _id: spec.id,
    countryScope: spec.scope,
    name: spec.name,
    description: "Sets the top marginal personal income tax rate",
    explanation: spec.description,
    policyDomain: "tax",
    subCategory: "Personal taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "medianIncome", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "medianIncome", weight: 1.0 },
      { metricCategoryId: "social", metricId: "incomeInequality", weight: -0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.4 },
    ],
    positions: [
      {
        positionId: `${spec.scope}_chair`,
        name: `Chair, ${spec.chamberLabel} Committee on Finance`,
        chamber: spec.chamber,
      },
      {
        positionId: `${spec.scope}_vice`,
        name: `Vice-Chair, ${spec.chamberLabel} Committee on Finance`,
        chamber: spec.chamber,
      },
    ],
    taxRateChange: { scope: "federal", taxType: "incomeTax" },
    policyOptions: taxRateOptions(spec.id, [
      {
        rate: 0,
        name: "Abolish Income Tax Act",
        description: "Eliminate the income tax",
        stance: "right",
        economic: 5,
        social: 0,
      },
      {
        rate: Math.max(5, Math.round(spec.standardRate * 0.4)),
        name: "Flat Tax Reform",
        description: "A low flat income tax",
        stance: "right",
        economic: 3,
        social: 0,
      },
      {
        rate: Math.max(10, Math.round(spec.standardRate * 0.7)),
        name: "Moderate Relief Act",
        description: "Cut top rates to spur investment",
        stance: "right",
        economic: 1,
        social: 0,
      },
      {
        rate: spec.standardRate,
        name: spec.name,
        description: "The baseline progressive tax schedule",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: Math.min(60, spec.standardRate + 10),
        name: "Progressive Surtax Act",
        description: "Raise top rates on high earners",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: Math.min(75, spec.standardRate + 22),
        name: "Solidarity Levy Act",
        description: "Steeply progressive top tax rate",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  };
}

export const expanded2027LegislationTypes: LegislationType[] =
  EXPANDED_INCOME_TAX_SPECS.map(buildIncomeTaxLaw);
