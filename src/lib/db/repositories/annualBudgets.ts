import type { NationalAnnualBudget } from "../types/annualBudget";
import type { CollectionSource } from "./source";

export function annualBudgetsCollection(db: CollectionSource) {
  return db.collection<NationalAnnualBudget>("annualBudgets");
}
