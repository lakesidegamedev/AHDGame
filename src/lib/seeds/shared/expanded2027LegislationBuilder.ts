import type { LegislationType, LegislationTypePosition } from "@/lib/db/types/legislation";
import type { MetricCategoryId } from "@/lib/db/types/stateMetrics";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
  type TaxRateOptionInput,
} from "@/lib/seeds/reference/policyOptionHelpers";

export interface Expanded2027ChamberInfo {
  countryScope: NonNullable<LegislationType["countryScope"]>;
  chamber: LegislationTypePosition["chamber"];
  chamberLabel: string;
}

function chamberPositions(
  info: Expanded2027ChamberInfo,
  domainLabel: string
): LegislationTypePosition[] {
  return [
    {
      positionId: `${info.countryScope}_chair`,
      name: `Chair, ${info.chamberLabel} Committee on ${domainLabel}`,
      chamber: info.chamber,
    },
    {
      positionId: `${info.countryScope}_vice`,
      name: `Vice-Chair, ${info.chamberLabel} Committee on ${domainLabel}`,
      chamber: info.chamber,
    },
  ];
}

export function buildExpanded2027TaxLaw(
  info: Expanded2027ChamberInfo,
  spec: {
    id: string;
    name: string;
    description: string;
    explanation: string;
    subCategory: string;
    committeeLabel: string;
    taxType: NonNullable<LegislationType["taxRateChange"]>["taxType"];
    effectMetricCategory: MetricCategoryId;
    effectMetricId: string;
    weightedMetricCategory: MetricCategoryId;
    weightedMetricId: string;
    weightedMetricWeight: number;
    balanceWeight: number;
    options: TaxRateOptionInput[];
  }
): LegislationType {
  return {
    _id: spec.id,
    countryScope: info.countryScope,
    name: spec.name,
    description: spec.description,
    explanation: spec.explanation,
    policyDomain: "tax",
    subCategory: spec.subCategory,
    nationalOnly: true,
    effectTarget: {
      metricCategoryId: spec.effectMetricCategory,
      metricId: spec.effectMetricId,
      scope: "national",
    },
    effectTargetsWeighted: [
      {
        metricCategoryId: spec.weightedMetricCategory,
        metricId: spec.weightedMetricId,
        weight: spec.weightedMetricWeight,
      },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: spec.balanceWeight },
    ],
    positions: chamberPositions(info, spec.committeeLabel),
    taxRateChange: { scope: "federal", taxType: spec.taxType },
    policyOptions: taxRateOptions(spec.id, spec.options),
  };
}

export function buildExpanded2027SpendingLaw(
  info: Expanded2027ChamberInfo,
  spec: {
    id: string;
    name: string;
    description: string;
    explanation: string;
    policyDomain: string;
    subCategory: string;
    budgetCategory: string;
    effectMetricCategory: MetricCategoryId;
    effectMetricId: string;
    isGrant?: boolean;
    gdpFractions: [number, number, number, number, number];
    labels: [string, string, string, string, string];
    explanations: [string, string, string, string, string];
  }
): LegislationType {
  return {
    _id: spec.id,
    countryScope: info.countryScope,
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
    positions: chamberPositions(info, spec.subCategory),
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
