/** Rating, crisis and inflation inputs consumed by assembleSovereignSnapshot. */
export const snapshotBudgetProjection = {
  debtToGdpRatio: 1,
  "economicFactors.inflationRate": 1,
  creditRating: 1,
  recoveryCredibilityBonusUntilTurn: 1,
  lastDefaultTurn: 1,
  crisisChoice: 1,
  sovereignCrisisState: 1,
} as const;
