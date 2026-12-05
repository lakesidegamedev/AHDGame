/** Supply-chain planning damps target reversals to settle oscillating site output. */
export function dampProducerPlanningStep(
  previous: number,
  target: number,
  previousDelta: number
): number {
  const delta = target - previous;
  if ((delta < 0 && previousDelta > 0) || (delta > 0 && previousDelta < 0)) {
    // Bound a reversal by the last step so even a discontinuous target settles.
    const limit = Math.abs(previousDelta) / 4;
    return previous + Math.sign(delta) * Math.min(Math.abs(delta) / 2, limit);
  }
  return target <= previous ? target : (previous + target) / 2;
}
