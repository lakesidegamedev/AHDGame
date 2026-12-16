const toleranceFor = (delta: number) => Math.max(0.005, Math.abs(delta) * 1e-12);

export function cashDeltaIsRepresented(balance: number, delta: number): boolean {
  const next = balance + delta;
  return (
    Number.isFinite(balance) &&
    Number.isFinite(next) &&
    (delta === 0 || (next !== balance && Math.abs(next - balance - delta) <= toleranceFor(delta)))
  );
}

/** Quote at most the requested cash, in cents compatible with the stored balance. */
export function cashAmountWithinPrecision(balance: number, signedLimit: number): number {
  if (!Number.isFinite(balance) || !Number.isFinite(signedLimit)) return 0;
  const limit = Math.abs(signedLimit);
  const sign = Math.sign(signedLimit);
  const rounded = Math.round(limit * 100) / 100;
  const amount = rounded <= limit ? rounded : Math.round((rounded - 0.01) * 100) / 100;
  if (cashDeltaIsRepresented(balance, sign * amount)) return amount;

  // A quarter is the smallest cent amount that is also a binary power of two.
  const magnitude = Math.max(Math.abs(balance), Math.abs(balance + signedLimit));
  const spacing = 2 ** (Math.floor(Math.log2(magnitude)) - 52);
  const step = Math.max(0.25, spacing);
  const aligned = Math.floor(limit / step) * step;
  return cashDeltaIsRepresented(balance, sign * aligned) ? aligned : 0;
}

/** Reject rounded mutations beyond half a native cent or flow-relative rounding noise. */
export function representedCashDelta(path: string, delta: number): Record<string, unknown> {
  if (!Number.isFinite(delta)) throw new Error("Cash delta must be finite");
  if (delta === 0) return {};
  const balance = { $ifNull: [`$${path}`, 0] };
  const next = { $add: [balance, delta] };
  const tolerance = toleranceFor(delta);
  return {
    $expr: {
      // Bind the before and after values within this write. All three
      // checks still use the live balance and the original arithmetic.
      $let: {
        vars: { current: balance, next },
        in: {
          $and: [
            { $ne: ["$$next", "$$current"] },
            { $lte: [{ $abs: "$$next" }, Number.MAX_VALUE] },
            {
              $lte: [
                { $abs: { $subtract: [{ $subtract: ["$$next", "$$current"] }, delta] } },
                tolerance,
              ],
            },
          ],
        },
      },
    },
  };
}
