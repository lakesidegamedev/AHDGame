/** A seated judge's positions. Callers exclude vacant seats. */
export interface SeatedJusticeLean {
  economicLean: number;
  socialLean: number;
}

export type CaseAxis = "economic" | "social";
export type MajorityDirection = 1 | -1;

/** Count each seated judge once, with ties and an empty bench yielding no majority. */
export function tallyBench(justices: readonly SeatedJusticeLean[], axis: CaseAxis) {
  let positiveCount = 0;
  let negativeCount = 0;
  let neutralCount = 0;
  for (const justice of justices) {
    const lean = axis === "economic" ? justice.economicLean : justice.socialLean;
    if (lean > 0) positiveCount++;
    else if (lean < 0) negativeCount++;
    else neutralCount++;
  }
  const majoritySide: MajorityDirection | 0 =
    positiveCount > negativeCount ? 1 : negativeCount > positiveCount ? -1 : 0;
  return { seatedCount: justices.length, positiveCount, negativeCount, neutralCount, majoritySide };
}
