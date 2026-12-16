import type { IndexPlan } from "@/lib/migrations/indexPlans";

// Restrict both indexes to grouped coupons. Most money moves do not
// participate in Treasury recovery and need no extra index entries.
const couponBatch = { kind: "sovereign_coupon_funded_batch_payout" };
export const COUPON_RECEIPT_INDEXES: IndexPlan[] = [
  {
    collection: "bankMoneyMoves",
    keys: { kind: 1, _id: 1, turn: 1 },
    options: { name: "bankMoneyMoves_coupon_budget_turn", partialFilterExpression: couponBatch },
  },
  {
    collection: "bankMoneyMoves",
    keys: { kind: 1, projectionsCompletedAt: 1 },
    options: { name: "bankMoneyMoves_coupon_projection", partialFilterExpression: couponBatch },
  },
];

// The existing FIFO index starts with fundId. Counts across funds need
// the open statuses first, without indexing historical payouts.
export const OPEN_REDEMPTIONS_INDEX: IndexPlan = {
  collection: "indexFundRedemptionQueue",
  keys: { status: 1, unitsBurnedAtRequest: 1 },
  options: {
    name: "indexFundRedemptionQueue_open_status",
    partialFilterExpression: { status: { $in: ["queued", "partial"] } },
  },
};
