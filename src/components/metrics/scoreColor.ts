/**
 * Maps a 0-100 score to a theme CSS color token for health rings, badges, and charts.
 * Tier boundaries mirror `getMetricBadge` in `@/lib/utils/metricScoring` so a ring's
 * color and a card's badge label always agree across light and dark themes.
 */
export function scoreColor(score: number): string {
  const s = Math.max(0, Math.min(100, score));
  if (s >= 90) return "color-mix(in srgb, var(--info) 45%, var(--success))";
  if (s >= 75) return "var(--success)";
  if (s >= 55) return "color-mix(in srgb, var(--success) 75%, var(--info))";
  if (s >= 40) return "var(--warning)";
  if (s >= 20) return "color-mix(in srgb, var(--warning) 50%, var(--error))";
  return "var(--error)";
}
