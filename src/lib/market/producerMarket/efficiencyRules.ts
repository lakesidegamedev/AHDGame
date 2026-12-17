/** Points of efficiency (positive = more output). Clamped so output never goes below a floor. */
export const ORGANISATIONAL_EFFICIENCY_MIN_FACTOR = 0.5;

function finite(x: number | undefined): number {
  return typeof x === "number" && Number.isFinite(x) ? x : 0;
}

export function organisationalOutputFactor(args: {
  /** State-company efficiency points (<= 0; 0 for private companies). */
  soeEfficiencyPp: number;
  /**
   * Where the plant is and what it knows: the state-metric profile (grid,
   * skills, crime, roads, broadband...), regional conditions and the tech
   * tree's margin bonus. Real conditions change output per worker.
   */
  regionalPp?: number;
}): number {
  const pp = Math.min(0, finite(args.soeEfficiencyPp)) + finite(args.regionalPp);
  return Math.max(ORGANISATIONAL_EFFICIENCY_MIN_FACTOR, 1 + pp / 100);
}
