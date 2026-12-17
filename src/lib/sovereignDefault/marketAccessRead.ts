import { canRedeemQuarter, type FundedTreasuries } from "@/lib/bonds/rules/sovereignCash";
import { isSovereignMarketLocked } from "./rules/marketAccess";
import type { Db } from "mongodb";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

/** Automatic placement also pauses for issuers that can already cover the quarter. */
export async function loadLockedSovereignBudgets(
  db: Db,
  budgetIds: readonly string[],
  turn: number,
  funding?: {
    faceDue: ReadonlyMap<string, number>;
    targets: FundedTreasuries["resetTreasuryTargets"];
  }
): Promise<Set<string>> {
  if (!budgetIds.length) return new Set();
  const ids = [...new Set(budgetIds)];
  const rows = await federalBudgetCollection(db)
    .find(
      { _id: { $in: ids }, ...(funding ? {} : { marketAccessLockedUntilTurn: { $gt: turn } }) },
      {
        projection: funding
          ? {
              countryId: 1,
              marketAccessLockedUntilTurn: 1,
              treasuryCashLocal: 1,
              "revenue.total": 1,
              "spending.total": 1,
              "bankSovereignClaims.amountLocal": 1,
            }
          : { _id: 1 },
      }
    )
    .toArray();
  const unavailable = new Set<string>();
  for (const row of rows) {
    if (!funding || isSovereignMarketLocked(row.marketAccessLockedUntilTurn, turn)) {
      unavailable.add(row._id);
      continue;
    }
    const country = row.countryId ?? (row._id === "federal" ? "US" : row._id);
    const cash = funding.targets?.get(country)?.cashLocal ?? row.treasuryCashLocal;
    if (canRedeemQuarter(row, cash, funding.faceDue.get(country) ?? 0)) unavailable.add(row._id);
  }
  return unavailable;
}
