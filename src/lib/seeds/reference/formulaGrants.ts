import type { FormulaGrant } from "@/lib/db/types/budget";

export const formulaGrants: FormulaGrant[] = [
  {
    programId: "medicaid",
    budgetCategory: "healthcare",
    programName: "Medicaid",
    poolPercentage: 15,
    formulaType: "poverty",
  },
  {
    programId: "highway_fund",
    budgetCategory: "infrastructure",
    programName: "Highway Trust Fund",
    poolPercentage: 5,
    formulaType: "population",
  },
  {
    programId: "education_block",
    budgetCategory: "education",
    programName: "Education Block Grant",
    poolPercentage: 4,
    formulaType: "hybrid",
    hybridWeights: { population: 0.5, poverty: 0.5 },
  },
  {
    programId: "snap",
    budgetCategory: "other",
    programName: "SNAP (Food Assistance)",
    poolPercentage: 3,
    formulaType: "poverty",
  },
];
