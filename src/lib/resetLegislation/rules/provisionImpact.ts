/**
 * Bill metric effects compare the proposed law's frozen modeled pressure with
 * the calibrated current-law choice at full implementation. See
 * reviewedLawMetricEffectDeltas; these estimates do not change observed metrics.
 */
import type { LawChoice } from "./eligibility";
import { familyMetricEffects, type FamilyResponseProfile } from "./familyMetricEffects";

export interface SnapshottedPrimaryMetricEffect {
  metricId: string;
  favorableNormalizedPoints: number;
}

/**
 * Compare a reviewed law proposal's frozen modeled pressure with the pressure
 * represented by the current-law choice at proposal time.
 *
 * The bill stores the proposed effects and current choice. The profile supplies
 * the five reviewed choice values; leave-to-states has no national program
 * pressure. Keeping this subtraction here lets bill-detail hosts share the same
 * portable rule without reaching for the database or current world state.
 */
export function reviewedLawMetricEffectDeltas(input: {
  currentChoice: LawChoice;
  profile: FamilyResponseProfile;
  proposedEffects: readonly SnapshottedPrimaryMetricEffect[];
}): SnapshottedPrimaryMetricEffect[] {
  const { currentChoice, profile, proposedEffects } = input;
  const current =
    currentChoice === "leave_to_states"
      ? []
      : familyMetricEffects(
          {
            id: profile.familyId,
            primaryMetricIds: proposedEffects
              .map((effect) => effect.metricId)
              .filter((metricId) => !profile.linkedResponses?.[metricId]),
          },
          currentChoice,
          profile
        );
  if (!current) return [];
  const currentById = new Map(
    current.map((effect) => [effect.metricId, effect.favorableNormalizedPoints])
  );

  return proposedEffects.flatMap((effect) => {
    if (!Number.isFinite(effect.favorableNormalizedPoints)) return [];
    return [
      {
        metricId: effect.metricId,
        favorableNormalizedPoints: Number(
          (effect.favorableNormalizedPoints - (currentById.get(effect.metricId) ?? 0)).toFixed(4)
        ),
      },
    ];
  });
}
