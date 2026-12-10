import { annualBudgetsCollection } from "@/lib/db/repositories/annualBudgets";
import type { Db } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import {
  isAnnualAppropriationCountry,
  type AnnualAppropriationCountry,
} from "./rules/annualAppropriations";

export async function findEnactedAnnualBudget(
  db: Db,
  worldId: string,
  countryId: AnnualAppropriationCountry,
  fiscalYear: number,
  turn: number
) {
  return annualBudgetsCollection(db).findOne(
    {
      worldId,
      countryId,
      fiscalYear: { $lte: fiscalYear },
      status: "enacted",
      effectiveFromTurn: { $lte: turn },
    },
    { sort: { fiscalYear: -1 } }
  );
}

export async function loadEnactedAnnualBudgets(
  db: Db,
  worldId: string,
  countries: readonly string[],
  maxFiscalYear: number,
  turn: number
) {
  const countryIds = countries.filter(isAnnualAppropriationCountry);
  if (!countryIds.length || !Number.isSafeInteger(maxFiscalYear)) return [];
  return annualBudgetsCollection(db)
    .find({
      worldId,
      countryId: { $in: countryIds },
      fiscalYear: { $lte: maxFiscalYear },
      status: "enacted",
      effectiveFromTurn: { $lte: turn },
    })
    .sort({ fiscalYear: -1 })
    .toArray();
}

export async function enactNationalAnnualBudget(
  db: Db,
  bill: Pick<Bill, "_id" | "countryId" | "budgetFiscalYear">,
  turn: number
) {
  if (
    bill.budgetFiscalYear == null ||
    !bill.countryId ||
    !isAnnualAppropriationCountry(bill.countryId)
  )
    return;
  await annualBudgetsCollection(db).updateOne(
    {
      billId: bill._id,
      countryId: bill.countryId,
      fiscalYear: bill.budgetFiscalYear,
      status: "tabled",
    },
    { $set: { status: "enacted", effectiveFromTurn: turn + 1 } }
  );
}
