/**
 * The proof every law level owes before it joins a catalog: moving up or down
 * one level must shift at least one metric by a step players can see.
 *
 * Measured fully funded, from a metric with room to move, after one and a half
 * game years. That is the best case, so a level that fails here can only do
 * less in a running world: other laws, the economy and thin funding pull back. Plain data in and out, no database, clock or dice,
 * so a proposed law can be tried before it is written into a catalog.
 */
import { LABOUR_MIGRATION_RULES } from "@/lib/demographics/flows/internationalMigration";
import { lawTargets } from "@/lib/politicalLegislation/dynamics";
import type { PoliticalLaw } from "@/lib/politicalLegislation/types";
import {
  lawPressureFallbackIds,
  modeledReachabilityIds,
} from "@/lib/resetMetrics/testing/metricReachability";
import {
  POLICY_PRESSURE_SCORE_POINTS,
  policyDriftFraction,
} from "@/lib/resetMetrics/rules/policyDrift";
import { effectivePolicyPressure } from "@/lib/resetMetrics/rules/policyPressure";
import type { LawFamilyDefinition, LegislativePosition } from "../catalog";
import { LAW_POSITIONS, type FamilyResponseProfile } from "../rules/familyMetricEffects";
import { LAW_LEVER_RULES, lawLeverTargets } from "../rules/lawLevers";

/** Turns a law gets to show its effect: one and a half game years. */
export const PROOF_TURNS = 72;
/** Condition points (0 to 100 scale) each step between neighbouring levels must move. */
export const MIN_STEP_POINTS = 1.5;

const SHARE_SETTLED = policyDriftFraction(PROOF_TURNS);

/**
 * Metrics that law pressure moves itself. Everything else is counted from the
 * economy, budget, population, elections or army, so naming it on a law proves
 * nothing. Poverty is left out on purpose: laws reach it, but by around a tenth
 * of a percentage point, too little to carry a law alone.
 */
const LAW_MOVED_METRICS: ReadonlySet<string> = new Set<string>([
  ...modeledReachabilityIds,
  ...lawPressureFallbackIds,
]);

/**
 * Families whose levels act through a game rule as well as, or instead of,
 * metric pressure. Each row reads the rule the turn uses, so the proof fails if
 * that rule stops telling the levels apart. `minStep` is the least that counts.
 */
const DIRECT_RULES: Readonly<
  Record<string, { read: (position: LegislativePosition) => number; minStep: number }>
> = {
  L52: { read: (position) => LABOUR_MIGRATION_RULES[position].maxPct, minStep: 0.001 },
  L04: leverRule("L04", 0.05),
  L05: leverRule("L05", 0.1),
  L07: leverRule("L07", 0.05),
  L08: leverRule("L08", 0.15),
  L48: leverRule("L48", 2),
  L56: leverRule("L56", 0.05),
  L70: leverRule("L70", 0.1),
};

/** A lever setting, measured from the centre choice as if that had been the opening law. */
function leverRule(familyId: string, minStep: number) {
  const { lever } = LAW_LEVER_RULES[familyId]!;
  return {
    read: (position: LegislativePosition) =>
      lawLeverTargets({ enacted: { [familyId]: position }, opening: { [familyId]: "center" } })[
        lever
      ],
    minStep,
  };
}

/**
 * Points each of the four steps moves the law's strongest metric. Pressure is
 * counted against the law a world opened with and then tapered, so each step is
 * scored from the opening choice that hides the most of it.
 */
export function pressureStepPoints(
  metricIds: readonly string[],
  response: readonly number[]
): number[] {
  if (!metricIds.some((id) => LAW_MOVED_METRICS.has(id))) return steps(response.map(() => 0));
  const perOpening = response.map((opening) =>
    steps(
      response.map(
        (value) =>
          effectivePolicyPressure(value - opening) * POLICY_PRESSURE_SCORE_POINTS * SHARE_SETTLED
      )
    )
  );
  return steps(response).map((_, i) => Math.min(...perOpening.map((moved) => moved[i]!)));
}

/** Same question for a 0 to 4 law book law, through the targets the turn composes. */
export function lawBookStepPoints(law: PoliticalLaw): number[] {
  const levels = [0, 1, 2, 3, 4].map((level) =>
    lawTargets(law.countryId, new Map([[law.id, level]]))
  );
  return [1, 2, 3, 4].map(
    (level) =>
      Math.max(
        0,
        ...law.targets.map(({ metricId }) =>
          Math.abs(levels[level]![metricId] - levels[level - 1]![metricId])
        )
      ) * SHARE_SETTLED
  );
}

/** Steps that fall short, as "<law>:<from>-<to>". A family with no working lever fails whole. */
export function unprovenFamilySteps(
  family: Pick<LawFamilyDefinition, "id" | "primaryMetricIds">,
  profile: FamilyResponseProfile | undefined
): string[] {
  const rule = DIRECT_RULES[family.id];
  if (rule) {
    return steps(LAW_POSITIONS.map(rule.read)).flatMap((moved, i) =>
      moved >= rule.minStep - 1e-9 ? [] : [`${family.id}:${i}-${i + 1}`]
    );
  }
  const perMetric = profile?.perMetricResponses ?? {};
  const sharedPrimaryIds = family.primaryMetricIds.filter((id) => perMetric[id] === undefined);
  const candidates = [
    ...(sharedPrimaryIds.length > 0
      ? [pressureStepPoints(sharedPrimaryIds, profile?.primaryResponse ?? [])]
      : []),
    ...family.primaryMetricIds
      .filter((id) => perMetric[id] !== undefined)
      .map((id) => pressureStepPoints([id], perMetric[id] ?? [])),
    ...Object.entries(profile?.linkedResponses ?? {}).map(([metricId, response]) =>
      pressureStepPoints([metricId], response ?? [])
    ),
  ];
  const moved = [0, 1, 2, 3].map((i) => Math.max(0, ...candidates.map((row) => row[i] ?? 0)));
  if (moved.every((points) => points === 0)) return [`${family.id}:none`];
  return shortSteps(family.id, moved);
}

export function unprovenLawBookSteps(law: PoliticalLaw): string[] {
  return shortSteps(law.id, lawBookStepPoints(law));
}

/** Try a law that is not in any catalog yet. `proven` is 1 when every step clears the bar. */
export function proposedLawProof(input: {
  metricIds: readonly string[];
  /** Strength of the five levels, far left to far right. */
  response: readonly number[];
}): { weakestStep: number; strongestStep: number; proven: 0 | 1 } {
  const moved =
    input.response.length === LAW_POSITIONS.length
      ? pressureStepPoints(input.metricIds, input.response)
      : [0];
  const weakestStep = Math.min(...moved);
  return {
    weakestStep,
    strongestStep: Math.max(...moved),
    proven: weakestStep >= MIN_STEP_POINTS ? 1 : 0,
  };
}

function steps(values: readonly number[]): number[] {
  return values.slice(1).map((value, i) => Math.abs(value - values[i]!));
}

function shortSteps(id: string, moved: readonly number[]): string[] {
  return moved.flatMap((points, i) => (points >= MIN_STEP_POINTS ? [] : [`${id}:${i}-${i + 1}`]));
}
