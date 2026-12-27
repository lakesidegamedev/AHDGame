import type {
  LegislationPolicyOption,
  LegislationType,
  LegislationTypePosition,
} from "@/lib/db/types/legislation";
import { policyOptions } from "@/lib/seeds/reference/policyOptionHelpers";

type CountryScope = NonNullable<LegislationType["countryScope"]>;
type ChamberKey = LegislationTypePosition["chamber"];

/**
 * Shared spec and builder for country-specific 2027 legislation files.
 * Every generated law uses a 5-option left-to-right ladder anchored at the
 * center baseline and hand-set `gdpCostFraction` values when funded.
 */
export interface CountryLaw2027Spec {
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

export interface CountryLegislation2027Options {
  countryScope: CountryScope;
  positionPrefix: string;
  committeeLabel: string;
  chamber: ChamberKey;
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

export function buildCountryLegislation2027(
  specs: readonly CountryLaw2027Spec[],
  config: CountryLegislation2027Options
): LegislationType[] {
  return specs.map((spec) => {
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
      countryScope: config.countryScope,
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
      positions: [
        {
          positionId: `${config.positionPrefix}_chair`,
          name: `Chair, ${config.committeeLabel} on ${spec.committee}`,
          chamber: config.chamber,
        },
        {
          positionId: `${config.positionPrefix}_vice`,
          name: `Vice-Chair, ${config.committeeLabel} on ${spec.committee}`,
          chamber: config.chamber,
        },
      ],
      policyOptions: spec.gdpCostFractions
        ? withExplicitGdpCosts(baseOptions, spec.gdpCostFractions)
        : baseOptions,
      source: "seed",
      isPermanent: true,
    };
  });
}
