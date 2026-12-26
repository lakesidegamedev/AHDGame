/**
 * Coarse single-axis voter lean label that intentionally does not separate
 * economic and social coordinates, encouraging polling for detailed views.
 */
import { getDisplayLean } from "@/lib/utils/demographics";

/** Scalar position (-5..+5) used to tint the coarse median voter lean label. */
export function medianVoterLeanTone(economicLean: number, socialLean: number): number {
  return getDisplayLean(economicLean, socialLean);
}

/** Map a single scalar lean (-5..+5) to a coarse 7-band label. */
export function medianVoterLeanFromScalar(displayLean: number): string {
  const v = Number.isFinite(displayLean) ? displayLean : 0;
  if (v <= -3.5) return "Far Left";
  if (v <= -1.75) return "Left";
  if (v <= -0.45) return "Center Left";
  if (v < 0.45) return "Center";
  if (v < 1.75) return "Center Right";
  if (v < 3.5) return "Right";
  return "Far Right";
}

/** Coarse overall voter lean label derived from economic and social axes. */
export function medianVoterLeanLabel(economicLean: number, socialLean: number): string {
  return medianVoterLeanFromScalar(getDisplayLean(economicLean, socialLean));
}
