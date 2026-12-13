import type { Db } from "mongodb";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import type { RegionalBudget } from "@/lib/db/types/regionalBudget";

type RegionalSupplyBudget = Pick<
  RegionalBudget,
  "_id" | "countryId" | "legislativeSupply" | "programSettlements"
>;

export function loadRegionalSupplyBudgets(db: Db, turn: number, start: number | null) {
  if (start === null || turn < start) return Promise.resolve<RegionalSupplyBudget[]>([]);
  return regionalBudgetsCollection<RegionalSupplyBudget>(db)
    .find({}, { projection: { countryId: 1, legislativeSupply: 1, programSettlements: 1 } })
    .toArray();
}

export function supplyProjection(
  turn: number,
  start: number | null,
  regional: boolean
): Record<string, 1> {
  if (start === null || turn < start) return {};
  return regional
    ? {
        countryId: 1,
        legislativeSupply: 1,
        "authorizedSpending.byCategory": 1,
        regionalProgramSettlements: 1,
      }
    : { legislativeSupply: 1, "spending.supplyPrograms": 1 };
}
