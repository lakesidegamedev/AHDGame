export const BILLS_APPROPRIATIONS_PERIOD_INDEX = {
  collection: "bills" as const,
  key: { "supplyPlan.periodStart": 1 } as const,
  name: "bills_appropriations_period",
  partialFilterExpression: { category: "appropriations" },
};

export const STATE_BILLS_APPROPRIATIONS_PERIOD_INDEX = {
  collection: "stateBills" as const,
  key: { "supplyPlan.periodStart": 1 } as const,
  name: "stateBills_appropriations_period",
  partialFilterExpression: { category: "appropriations" },
};

export const SUPPLY_BILL_PERIOD_INDEXES = [
  BILLS_APPROPRIATIONS_PERIOD_INDEX,
  STATE_BILLS_APPROPRIATIONS_PERIOD_INDEX,
] as const;
