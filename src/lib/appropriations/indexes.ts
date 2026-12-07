export const SUPPLY_BILL_PERIOD_INDEXES = (["bills", "stateBills"] as const).map((collection) => ({
  collection,
  key: { "supplyPlan.periodStart": 1 } as const,
  name: `${collection}_appropriations_period`,
  partialFilterExpression: { category: "appropriations" },
}));
