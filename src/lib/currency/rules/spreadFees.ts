/** Pure spread fee rounding helper for forex trades. */
export function calculateSpreadFee(amount: number, spreadRate: number): number {
  return Math.round(amount * spreadRate);
}
