const MAX_FUNDING_RATIO = 2;

/** Each additional dollar buys a smaller gain, with normal funding anchored at full strength. */
export function appropriationEffectStrength(fundingRatio: number): number {
  if (!Number.isFinite(fundingRatio) || fundingRatio <= 0) return 0;
  const funded = Math.min(MAX_FUNDING_RATIO, fundingRatio);
  return (funded * (4 - funded)) / 3;
}

const MAX_EFFECT_STRENGTH = appropriationEffectStrength(MAX_FUNDING_RATIO);

export function clampMetricEffectStrength(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(MAX_EFFECT_STRENGTH, value)) : 0;
}

/** Older settlement records store only the fraction of the program delivered. */
export function readMetricEffectMultiplier(
  implementationFactor: number,
  metricEffectMultiplier?: number
): number {
  if (!Number.isFinite(implementationFactor) || implementationFactor <= 0) return 0;
  return metricEffectMultiplier !== undefined && Number.isFinite(metricEffectMultiplier)
    ? clampMetricEffectStrength(metricEffectMultiplier)
    : Math.min(1, implementationFactor);
}
