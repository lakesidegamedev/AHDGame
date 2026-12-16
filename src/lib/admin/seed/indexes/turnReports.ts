import type { IndexPlan } from "@/lib/migrations/indexPlans";

// The closing report reads the latest filled orders. The transfer-pricing
// audit needs an index for each branch of its pending-or-accrued lookup.
export const TURN_REPORT_INDEXES: IndexPlan[] = [
  {
    collection: "shareOrders",
    keys: { status: 1, updatedAt: -1 },
    options: { name: "shareOrders_status_updatedAt" },
  },
  {
    collection: "supplyAgreements",
    keys: { transferPricingPendingAssessment: 1 },
    options: {
      name: "supplyAgreements_transferPricingPendingAssessment",
      partialFilterExpression: { transferPricingPendingAssessment: { $exists: true } },
    },
  },
  {
    collection: "supplyAgreements",
    keys: { transferPricingExposureAnchor: 1 },
    options: {
      name: "supplyAgreements_transferPricingExposureAnchor",
      partialFilterExpression: { transferPricingExposureAnchor: { $gte: 1 } },
    },
  },
];
