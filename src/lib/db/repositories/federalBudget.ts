import { COUNTRY_CONFIGS } from "@/lib/constants/countriesTables";
import type { Collection, Document } from "mongodb";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { CollectionSource } from "./source";

export function nationalBudgetCountryFilter(countries: readonly string[]) {
  return {
    $or: [
      { countryId: { $in: [...countries] } },
      {
        _id: { $in: countries.map((id) => (id === COUNTRY_CONFIGS.US.id ? "federal" : id)) },
        countryId: { $exists: false },
      },
    ],
  };
}

/** Canonical national keys also identify budgets saved before the country field existed. */
export function withNationalBudgetCountry<T extends { _id: string; countryId?: string }>(
  budget: T
): T {
  if (budget.countryId) return budget;
  return { ...budget, countryId: budget._id === "federal" ? COUNTRY_CONFIGS.US.id : budget._id };
}

/**
 * Typed handle on the `federalBudget` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("federalBudget")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function federalBudgetCollection<TSchema extends Document = FederalBudget>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("federalBudget");
}
