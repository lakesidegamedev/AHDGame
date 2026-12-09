import type { Db } from "mongodb";
import { bookPrimarySpendingPerTurn } from "@/lib/budget/rules/fiscalScale";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

/** Treasury cash, book primary spending and fiscal scale per country, for stage 2 public funding. */
export async function loadTreasuryFundingBudgets(
  db: Db
): Promise<
  Map<string, { budgetId: string; cashLocal: number; scale: number; bookPrimaryPerTurn: number }>
> {
  const rows = await federalBudgetCollection(db)
    .find(
      {},
      {
        projection: {
          countryId: 1,
          treasuryCashLocal: 1,
          "fiscalScale.scale": 1,
          "spending.total": 1,
          "spending.debtInterest": 1,
        },
      }
    )
    .toArray();
  const out = new Map<
    string,
    { budgetId: string; cashLocal: number; scale: number; bookPrimaryPerTurn: number }
  >();
  for (const b of rows) {
    const scale = b.fiscalScale?.scale;
    if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) continue;
    out.set(String(b.countryId ?? b._id), {
      budgetId: String(b._id),
      cashLocal: b.treasuryCashLocal ?? 0,
      scale,
      bookPrimaryPerTurn: bookPrimarySpendingPerTurn(b.spending),
    });
  }
  return out;
}
