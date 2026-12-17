import type { IndexPlan } from "@/lib/migrations/indexPlans";

// Use only the equality key for each borrower or benchmark currency. Adding
// status or origination turn would reorder the floating-point sums.
export const LOAN_QUOTE_INDEXES: IndexPlan[] = [
  {
    collection: "bankLoans",
    keys: { borrowerId: 1 },
    options: {
      name: "bankLoans_corporate_borrower",
      partialFilterExpression: { borrowerType: "corporation" },
    },
  },
  {
    collection: "bankLoans",
    keys: { currency: 1 },
    options: {
      name: "bankLoans_commercial_benchmark",
      partialFilterExpression: {
        borrowerType: "corporation",
        constructionCollateral: null,
        sbaCountry: null,
      },
    },
  },
];
