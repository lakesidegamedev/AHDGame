import type { FormulaGrant } from "@/lib/db/types/budget";

/**
 * US intergovernmental formula grants (~18.5% of federal revenue, ~$1.0T on FY2026
 * receipts). Sized to real federal grant outflows so Highway and Education stay
 * inside their category caps without overflowing into national mandates.
 */
export const formulaGrants: FormulaGrant[] = [
  {
    programId: "medicaid",
    budgetCategory: "healthcare",
    programName: "Medicaid",
    poolPercentage: 11.5,
    formulaType: "poverty",
  },
  {
    programId: "highway_fund",
    budgetCategory: "infrastructure",
    programName: "Highway Trust Fund",
    poolPercentage: 2.2,
    formulaType: "population",
  },
  {
    programId: "education_block",
    budgetCategory: "education",
    programName: "Education Block Grant",
    poolPercentage: 1.4,
    formulaType: "hybrid",
    hybridWeights: { population: 0.5, poverty: 0.5 },
  },
  {
    programId: "snap",
    budgetCategory: "incomeSecurity",
    programName: "SNAP (Food Assistance)",
    poolPercentage: 3.4,
    formulaType: "poverty",
  },
];
