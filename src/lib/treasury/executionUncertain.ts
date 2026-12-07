/**
 * Signals a legacy treasury execution whose money movement is uncertain.
 * Its executing claim must stay closed until an operator reconciles it.
 */
export class TreasuryExecutionUncertainError extends Error {
  /** Discriminator, so a structured-clone or cross-realm copy still matches. */
  readonly treasuryStateUncertain = true;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TreasuryExecutionUncertainError";
  }
}

/**
 * True when the error says the treasury may have been debited without a
 * matching credit. Checked by property rather than `instanceof` so it
 * survives a re-thrown or wrapped copy.
 */
export function isTreasuryExecutionUncertain(error: unknown): boolean {
  return (
    error instanceof TreasuryExecutionUncertainError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { treasuryStateUncertain?: unknown }).treasuryStateUncertain === true)
  );
}
