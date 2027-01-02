import { v2VotePosition } from "@/lib/resetLegislation/rules/politicalPositions";
import { v2EnactmentApproval } from "@/lib/resetLegislation/rules/voterReactions";
/** Reset-law bill displays use the frozen proposal price, including retained claims. */
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { ResetLawProvision } from "@/lib/db/types/legislation";
import { primaryMetricById } from "@/lib/resetMetrics/catalog";
import { resetLawFamilyById } from "@/lib/resetLegislation/catalog";
import {
  familyMetricEffects,
  familyResponseProfile,
} from "@/lib/resetLegislation/rules/familyMetricEffects";
import { lawLeverNote } from "@/lib/resetLegislation/rules/lawLevers";
import { reviewedLawMetricEffectDeltas } from "@/lib/resetLegislation/rules/provisionImpact";
import type { ProvisionDisplay } from "./types";

function choiceDirection(choice: string): {
  effectDirection: number;
  directionLabel: "Left" | "Center" | "Right";
} {
  if (choice === "far_left" || choice === "center_left") {
    return { effectDirection: -1, directionLabel: "Left" };
  }
  if (choice === "center_right" || choice === "far_right") {
    return { effectDirection: 1, directionLabel: "Right" };
  }
  return { effectDirection: 0, directionLabel: "Center" };
}

export function resolveResetLawProvision(provision: ResetLawProvision): ProvisionDisplay {
  const currentCost = provision.currentAnnualAllocationSnapshot;
  // The reviewed allocation is only the new program. The snapshot delta also
  // accounts for source claims retained or superseded by this proposal.
  const proposedCost = currentCost + provision.annualAllocationDeltaSnapshot;
  const family = resetLawFamilyById(provision.familyId);
  const profile = familyResponseProfile(provision.familyId);
  // Compare live proposed vs live current so balance retunes never skew the delta.
  const liveProposed =
    family && profile
      ? provision.reviewedOption.choice === "leave_to_states"
        ? (familyMetricEffects(family, "center", profile)?.map((effect) => ({
            metricId: effect.metricId,
            favorableNormalizedPoints: 0,
          })) ?? null)
        : familyMetricEffects(family, provision.reviewedOption.choice, profile)
      : null;
  const metricEffects = profile
    ? reviewedLawMetricEffectDeltas({
        currentChoice: provision.currentChoiceSnapshot,
        profile,
        proposedEffects: liveProposed ?? provision.primaryMetricEffectsSnapshot,
      }).map((effect) => ({
        metric: primaryMetricById(effect.metricId)?.name ?? `Metric ${effect.metricId}`,
        favorableNormalizedDelta: effect.favorableNormalizedPoints,
      }))
    : [];
  const { effectDirection, directionLabel } = choiceDirection(provision.reviewedOption.choice);
  const leverNote =
    provision.reviewedOption.scope === "national"
      ? (lawLeverNote(
          provision.familyId,
          provision.reviewedOption.choice,
          provision.currentChoiceSnapshot
        ) ?? undefined)
      : undefined;

  return {
    legislationTypeName: family?.title ?? provision.titleSnapshot,
    current: {
      name: provision.currentLawSnapshot,
      explanation: provision.currentLawDescriptionSnapshot,
    },
    proposed: { name: provision.titleSnapshot, explanation: provision.descriptionSnapshot },
    economic: v2VotePosition(provision)?.economic,
    social: v2VotePosition(provision)?.social,
    effectDirection,
    directionLabel,
    fiscal: {
      currencyCode: COUNTRY_CURRENCY_MAP[provision.reviewedOption.country],
      current: { cost: currentCost, revenue: 0, net: -currentCost },
      proposed: { cost: proposedCost, revenue: 0, net: -proposedCost },
      netDelta: -provision.annualAllocationDeltaSnapshot,
      transitionCost: provision.reviewedOption.accruedTransitionLiability,
    },
    metricEffects,
    ...(leverNote ? { leverNote } : {}),
    bucketApprovals: v2EnactmentApproval([provision], provision.reviewedOption.country),
  };
}
