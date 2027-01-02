/**
 * What each choice of a law family does to the public conditions it names.
 *
 * `primaryResponse` applies to every metric the family lists unless a metric
 * has a dedicated `perMetricResponses` curve for two-sided trade-offs.
 * `linkedResponses` adds metrics whose strength is authored separately, for
 * families whose listed metric is counted from the economy or the budget and so
 * cannot be moved by law pressure. Every reader (the bill picker, the opening
 * law, the turn) goes through here, so a retune reaches laws already in force
 * as well as new bills.
 */
import type { LawFamilyDefinition, LegislativePosition } from "../catalog";
import profiles from "../provisionalBalanceProfiles.json";

/** Spending-only choices that are not wired to move any national measure. */
const SPENDING_ONLY_FAMILIES: ReadonlySet<string> = new Set();

export const LAW_POSITIONS: readonly LegislativePosition[] = [
  "far_left",
  "center_left",
  "center",
  "center_right",
  "far_right",
];

export interface FamilyMetricEffect {
  metricId: string;
  favorableNormalizedPoints: number;
}

export interface FamilyResponseProfile {
  familyId: string;
  primaryResponse: readonly number[];
  perMetricResponses?: Readonly<Record<string, readonly number[] | undefined>>;
  linkedResponses?: Readonly<Record<string, readonly number[] | undefined>>;
}

const profileByFamily = new Map<string, FamilyResponseProfile>(
  (profiles as readonly FamilyResponseProfile[]).map((profile) => [profile.familyId, profile])
);

export function familyResponseProfile(familyId: string): FamilyResponseProfile | undefined {
  return profileByFamily.get(familyId);
}

/** Effects of one of the five choices. Null for a choice or profile that has none authored. */
export function familyMetricEffects(
  family: Pick<LawFamilyDefinition, "id" | "primaryMetricIds">,
  choice: string,
  profile: FamilyResponseProfile | undefined = profileByFamily.get(family.id)
): FamilyMetricEffect[] | null {
  const index = (LAW_POSITIONS as readonly string[]).indexOf(choice);
  const response = index >= 0 ? profile?.primaryResponse[index] : undefined;
  if (!profile || response === undefined || !Number.isFinite(response)) return null;
  if (SPENDING_ONLY_FAMILIES.has(family.id)) return [];
  const seen = new Set<string>();
  const effects: FamilyMetricEffect[] = [];
  for (const metricId of family.primaryMetricIds) {
    if (seen.has(metricId)) continue;
    const dedicated = profile.perMetricResponses?.[metricId]?.[index];
    const points = dedicated !== undefined && Number.isFinite(dedicated) ? dedicated : response;
    seen.add(metricId);
    effects.push({ metricId, favorableNormalizedPoints: points });
  }
  for (const [metricId, responses] of Object.entries(profile.linkedResponses ?? {})) {
    if (seen.has(metricId)) continue;
    const linked = responses?.[index];
    if (linked !== undefined && Number.isFinite(linked)) {
      seen.add(metricId);
      effects.push({ metricId, favorableNormalizedPoints: linked });
    }
  }
  return effects.length > 0 ? effects : null;
}

/** Every metric a family moves: the ones it lists, then the separately authored ones. */
export function familyMetricIds(
  family: Pick<LawFamilyDefinition, "id" | "primaryMetricIds">
): string[] {
  if (SPENDING_ONLY_FAMILIES.has(family.id)) return [];
  return [
    ...new Set([
      ...family.primaryMetricIds,
      ...Object.keys(profileByFamily.get(family.id)?.linkedResponses ?? {}),
    ]),
  ];
}
