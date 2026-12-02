/**
 * Party fund request thresholds. A request above the party's limit requires
 * the extra approval policy; a request at or below it uses the normal process.
 */
export function exceedsRequestFundsThreshold(
  amount: number,
  threshold: number | null | undefined
): boolean {
  return threshold != null && amount > threshold;
}
