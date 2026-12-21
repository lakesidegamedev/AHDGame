import type { Achievement } from "@/lib/db/types/achievement";

/**
 * Achievements excluded from Completionist requirements because they represent
 * manual staff grants, real-money/historical era attendance, or rare luck events.
 */
export const COMPLETIONIST_EXCLUDED_SLUGS: ReadonlySet<string> = new Set([
  "completionist",
  "alpha_tester",
  "beta1_veteran",
  "beta2_veteran",
  "iteration4_founder",
  "iteration2_veteran",
  "iteration3_pioneer",
  "patreon_supporter_plus",
  "wiki_contributor",
  "died_in_office_justice",
]);

/** Whether an achievement definition must be held to earn Completionist. */
export function isRequiredForCompletionist(
  definition: Pick<Achievement, "slug" | "triggerType">
): boolean {
  if (definition.triggerType === "manual_only") return false;
  return !COMPLETIONIST_EXCLUDED_SLUGS.has(definition.slug);
}
