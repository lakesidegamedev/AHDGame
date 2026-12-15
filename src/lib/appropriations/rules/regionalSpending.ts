import type { SupplyState } from "../rules";
import {
  fiscalSupply,
  regionalSupplyLine,
  suppliedCategories,
  type RegionalSupplyRow,
} from "./programFunding";

interface Categories {
  byCategory?: Record<string, number>;
}

export interface StateSupplyBudget {
  _id: string;
  stateId?: string;
  countryId?: string;
  spending?: Categories;
  authorizedSpending?: Categories;
  legislativeSupply?: SupplyState;
  regionalProgramSettlements?: Record<string, RegionalSupplyRow>;
}

export interface RegionalSupplyBudget {
  _id: string;
  countryId: string;
  legislativeSupply?: SupplyState;
  programSettlements?: Record<string, RegionalSupplyRow>;
}

export function fundedRegionalSpending(
  stateBudgets: readonly StateSupplyBudget[],
  regionalBudgets: readonly RegionalSupplyBudget[],
  turn: number,
  start: number | null
) {
  const byState = new Map<string, Record<string, number>>();
  for (const budget of stateBudgets) {
    const id = budget.stateId ?? budget._id;
    const supply = fiscalSupply(budget.countryId ?? "US", budget.legislativeSupply, turn, start);
    const booked = budget.spending?.byCategory ?? {};
    byState.set(
      id,
      supply
        ? suppliedCategories(
            budget.authorizedSpending?.byCategory ?? booked,
            Object.values(budget.regionalProgramSettlements ?? {}).map(regionalSupplyLine),
            supply
          )
        : booked
    );
  }

  // A dedicated regional ledger owns both the program claims and their supply.
  for (const region of regionalBudgets) {
    const supply = fiscalSupply(region.countryId, region.legislativeSupply, turn, start);
    if (!supply && byState.has(region._id)) continue;
    const lines = Object.values(region.programSettlements ?? {}).map(regionalSupplyLine);
    const authorized: Record<string, number> = {};
    for (const line of lines)
      authorized[line.category] = (authorized[line.category] ?? 0) + line.annual;
    byState.set(region._id, supply ? suppliedCategories(authorized, lines, supply) : authorized);
  }
  return byState;
}
