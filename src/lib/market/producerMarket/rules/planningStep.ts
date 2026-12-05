/** Supply-chain planning damps target reversals to settle oscillating site output. */
const reverses = (delta: number, previousDelta: number) =>
  (delta < 0 && previousDelta > 0) || (delta > 0 && previousDelta < 0);

export function tightenProducerPlanningOscillation(
  delta: number,
  previousDelta: number,
  reversalCount: number,
  oscillationBound: number
): { reversalCount: number; oscillationBound: number } | undefined {
  const reversed = reverses(delta, previousDelta);
  if (!reversed && reversalCount < 2) return undefined;
  return {
    reversalCount: reversed ? Math.min(255, reversalCount + 1) : reversalCount,
    // Keep tightening after a second reversal, even through same-direction steps.
    oscillationBound: reversalCount === 0 ? Math.abs(previousDelta) : oscillationBound * 0.5,
  };
}

export function dampProducerPlanningStep(
  previous: number,
  target: number,
  previousDelta: number,
  reversalCount = 0,
  oscillationBound = Infinity
): number {
  const delta = target - previous;
  if (reversalCount >= 2)
    return (
      previous +
      Math.sign(delta) * Math.min(Math.abs(delta) / (reversalCount + 1), oscillationBound)
    );
  if (reverses(delta, previousDelta)) {
    // Bound a reversal by the last step so even a discontinuous target settles.
    const limit = Math.abs(previousDelta) / 4;
    return previous + Math.sign(delta) * Math.min(Math.abs(delta) / 2, limit);
  }
  return target <= previous ? target : (previous + target) / 2;
}
