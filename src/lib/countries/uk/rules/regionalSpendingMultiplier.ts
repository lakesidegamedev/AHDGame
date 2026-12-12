import { readMetricEffectMultiplier } from "@/lib/appropriations/rules/effectStrength";

/** A region's delivered spending policies move property and commercial values relative to neutral. */
export function computeSpendingMultiplier(
  policies: readonly { legislationTypeId: string; policyOptionId: string }[],
  legislationTypes: ReadonlyMap<string, { policyOptions?: readonly { id: string }[] }>,
  settlements?: ReadonlyMap<
    string,
    { implementationFactor: number; metricEffectMultiplier?: number }
  >
): number {
  let policyCount = 0;
  let totalDeviation = 0;
  for (const policy of policies) {
    const options = legislationTypes.get(policy.legislationTypeId)?.policyOptions;
    if (!options) continue;
    const selected = options.findIndex((option) => option.id === policy.policyOptionId);
    if (selected < 0) continue;
    const neutral = Math.floor(options.length / 2);
    const settled = settlements?.get(policy.legislationTypeId);
    const strength = readMetricEffectMultiplier(
      settled?.implementationFactor ?? 1,
      settled?.metricEffectMultiplier
    );
    totalDeviation += (neutral - selected) * 0.1 * strength;
    policyCount++;
  }
  return policyCount ? 1 + totalDeviation / policyCount : 1;
}
