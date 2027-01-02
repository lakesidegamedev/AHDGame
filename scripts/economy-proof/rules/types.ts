/** What one arm of a proof records after each turn. Money is in anchor units per turn. */
export interface TurnReading {
  turn: number;
  /** Named figures the verdict is judged on. */
  metrics: Record<string, number>;
  /** Accounting identities, as a residual over the size of the flow. Zero is exact. */
  residuals: Record<string, number>;
}
