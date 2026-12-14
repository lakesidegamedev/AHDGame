const MONETARY_LAG_TURNS = 12;
/** Fraction of the spot rate that takes effect immediately (before lag). */
const SPOT_RATE_IMMEDIATE_WEIGHT = 0.3;
/** Policy jump (pp vs trailing average) above which shock transmission accelerates. */
const SHOCK_TRANSMISSION_THRESHOLD_PP = 3.5;
/** Maximum immediate spot weight during decisive crisis rate moves. */
const SHOCK_TRANSMISSION_MAX_WEIGHT = 0.75;

/** Ordinary changes transmit 30% immediately. Large moves can transmit up to 75%. */
export function computeEffectivePrimeRate(spotRate: number, history?: readonly number[]): number {
  if (!history || history.length === 0) return spotRate;

  // Take at most the last MONETARY_LAG_TURNS entries (most recent last)
  const window = history.slice(-MONETARY_LAG_TURNS);
  const n = window.length;

  // Trailing weighted average: older entries (further from now) get more weight
  // because they've had more time to propagate. Minimum weight of 1/LAG so even
  // the most recent history entry contributes something to the trailing component.
  let weightedSum = 0;
  let totalWeight = 0;
  for (let i = 0; i < n; i++) {
    const turnsAgo = n - 1 - i;
    const propagation = Math.max(
      1 / MONETARY_LAG_TURNS,
      Math.min(1, turnsAgo / MONETARY_LAG_TURNS)
    );
    weightedSum += window[i] * propagation;
    totalWeight += propagation;
  }

  const trailingAvg = totalWeight > 0 ? weightedSum / totalWeight : spotRate;
  const excessJump = Math.max(
    0,
    Math.abs(spotRate - trailingAvg) - SHOCK_TRANSMISSION_THRESHOLD_PP
  );
  const immediateWeight = Math.min(
    SHOCK_TRANSMISSION_MAX_WEIGHT,
    SPOT_RATE_IMMEDIATE_WEIGHT +
      (excessJump / 12) * (SHOCK_TRANSMISSION_MAX_WEIGHT - SPOT_RATE_IMMEDIATE_WEIGHT)
  );

  return immediateWeight * spotRate + (1 - immediateWeight) * trailingAvg;
}
