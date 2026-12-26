/**
 * Minimum lifetime, in turns, for legacy tick-tapered crises and interactive
 * decision windows. One turn is one hour; players do not play 24 hours a day,
 * so any crisis requiring a player decision stays open for at least 24 turns.
 * Passive / non-interactive crises (such as short regional disasters) keep
 * their authored duration instead of being stretched to 24 turns.
 */
export const MIN_CRISIS_DURATION_TURNS = 24;
export const MIN_INTERACTIVE_RESPONSE_TURNS = 24;
export const MIN_INTERACTIVE_RESPONSE_MINUTES = MIN_INTERACTIVE_RESPONSE_TURNS * 60;

/**
 * Apply the minimum-duration floor. `null` (indefinite) passes through unchanged;
 * any finite value is raised to at least `MIN_CRISIS_DURATION_TURNS`.
 */
export function floorCrisisDuration(duration: number | null): number | null {
  if (duration === null) return null;
  return Math.max(MIN_CRISIS_DURATION_TURNS, duration);
}

/**
 * Resolve the effective duration of a crisis from its authored length.
 * - Indefinite (`null`) passes through unchanged.
 * - Interactive crises (carrying a decision tree or global response) are
 *   floored to `MIN_INTERACTIVE_RESPONSE_TURNS` (24 turns = 24 hours) so
 *   players across time zones have a realistic window to respond.
 * - Non-interactive / passive crises keep their authored duration.
 */
export function resolveCrisisDuration(
  authoredDuration: number | null,
  options: { interactive: boolean }
): number | null {
  if (authoredDuration === null) return null;
  if (options.interactive) {
    return Math.max(MIN_INTERACTIVE_RESPONSE_TURNS, authoredDuration);
  }
  return authoredDuration;
}
