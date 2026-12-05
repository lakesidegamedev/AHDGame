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
    // Contract persistent cycles on every step, including same-direction steps.
    oscillationBound:
      reversalCount === 0
        ? Math.abs(previousDelta)
        : oscillationBound * (reversalCount >= 2 ? 0.25 : 0.5),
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
  const reversed = reverses(delta, previousDelta);
  if (reversalCount >= 2 || reversed) {
    // Keep the 1/4 reversal bound while capping ongoing multi-step cycles by oscillationBound.
    const step = Math.min(
      reversed ? Math.abs(previousDelta) / 4 : Math.abs(delta) / (reversalCount + 1),
      reversed ? Math.abs(delta) / 2 : oscillationBound,
      reversalCount >= 2 ? oscillationBound : Infinity
    );
    return previous + Math.sign(delta) * step;
  }
  if (target <= previous) return target;
  return previous + (target - previous) * (reversalCount === 0 && previousDelta > 0 ? 0.75 : 0.5);
}
