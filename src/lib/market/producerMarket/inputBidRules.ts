/**
 * Producers leave room for ordinary price movement when buying inputs.
 * Both the last clearing price and the plant's economic willingness to pay
 * (derived from expected output value) can lift the bid limit above a stale
 * local reference, bounded at 5x reference so runaway bids stay capped.
 */
export const MAX_INPUT_BID_REFERENCE_MULTIPLE = 5;

export function producerInputBidLimit(input: {
  referenceUnitPrice: number;
  headroom: number;
  clearingUnitPrice?: number;
  economicCapUnitPrice?: number;
}): number {
  const reference = input.referenceUnitPrice;
  const ordinary = reference * input.headroom;
  const ceiling = reference * MAX_INPUT_BID_REFERENCE_MULTIPLE;
  let limit = ordinary;
  const cleared = input.clearingUnitPrice;
  if (cleared != null && Number.isFinite(cleared) && cleared > reference) {
    limit = Math.max(limit, Math.min(cleared * input.headroom, ceiling));
  }
  const economic = input.economicCapUnitPrice;
  if (economic != null && Number.isFinite(economic) && economic > limit) {
    limit = Math.max(limit, Math.min(economic, ceiling));
  }
  return limit;
}
