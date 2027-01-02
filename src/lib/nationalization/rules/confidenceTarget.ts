import { INVESTOR_CONFIDENCE_BASELINE } from "../constants";

/** Regional investor mood that counts as normal. */
const NEUTRAL_MOOD = 60;
/** Points of national confidence per point of mood away from normal. */
const MOOD_WEIGHT = 0.25;
/** Most a fully discredited central bank takes off. Its bond spread is charged separately. */
const SCRUTINY_MAX_PENALTY = 5;
/** Bad mood and a bad central bank together never push the target lower than this much. */
export const CONFIDENCE_MAX_MOOD_PENALTY = 10;

const finite = (value: number | undefined, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/**
 * Where a country's investor confidence settles. A good mood can make up for a
 * distrusted central bank, but confidence never settles above the baseline.
 */
export function investorConfidenceTarget(input: {
  /** Average investor mood across the country's regions, 0 to 100. */
  mood: number | undefined;
  /** Scrutiny of the central bank chair, 0 to 100. */
  scrutiny: number | undefined;
}): number {
  const mood = (finite(input.mood, NEUTRAL_MOOD) - NEUTRAL_MOOD) * MOOD_WEIGHT;
  const scrutiny =
    (Math.max(0, Math.min(100, finite(input.scrutiny, 0))) / 100) * SCRUTINY_MAX_PENALTY;
  const shift = Math.max(-CONFIDENCE_MAX_MOOD_PENALTY, Math.min(0, mood - scrutiny));
  return INVESTOR_CONFIDENCE_BASELINE + shift;
}
