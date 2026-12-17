import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { fiscalSupply, suppliedCategories } from "@/lib/appropriations/rules/programFunding";
import { isAnnualAppropriationCountry } from "@/lib/budget/rules/annualAppropriations";
import type { Db } from "mongodb";
import { bookPrimarySpendingPerTurn } from "@/lib/budget/rules/fiscalScale";
import {
  federalBudgetCollection,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import {
  loadResetTreasuryCashTargets,
  type ResetTreasuryCashTarget,
} from "@/lib/resetFinance/treasuryTarget";

interface TreasuryFundingBudget {
  budgetId: string;
  cashLocal: number;
  scale: number;
  bookPrimaryPerTurn: number;
  resetTarget?: ResetTreasuryCashTarget;
}

/** Treasury cash, book primary spending and fiscal scale per country, for stage 2 public funding. */
export async function loadTreasuryFundingBudgets(
  db: Db,
  turn = 0
): Promise<Map<string, TreasuryFundingBudget>> {
  const supplyStart = appropriationsStartTurn();
  const rows = await federalBudgetCollection(db)
    .find(
      {},
      {
        projection: {
          countryId: 1,
          ...(supplyStart !== null
            ? { legislativeSupply: 1, "spending.byCategory": 1, "spending.supplyPrograms": 1 }
            : {}),
          treasuryCashLocal: 1,
          "fiscalScale.scale": 1,
          "spending.total": 1,
          "spending.debtInterest": 1,
        },
      }
    )
    .toArray();
  const countryIds = rows.map((stored) =>
    String(withNationalBudgetCountry(stored).countryId ?? stored._id)
  );
  const resetTargets = await loadResetTreasuryCashTargets(db, countryIds);
  const out = new Map<string, TreasuryFundingBudget>();
  for (const stored of rows) {
    const b = withNationalBudgetCountry(stored);
    const scale = b.fiscalScale?.scale;
    if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) continue;
    const supply =
      b.countryId &&
      isAnnualAppropriationCountry(b.countryId) &&
      (resetTargets.has(b.countryId) || !b.legislativeSupply?.grants.length)
        ? undefined
        : fiscalSupply(b.countryId, b.legislativeSupply, turn, supplyStart, "national");
    const booked = b.spending?.byCategory ?? {};
    const actual = suppliedCategories(booked, b.spending?.supplyPrograms, supply);
    const delta = Object.entries(actual).reduce(
      (sum, [key, amount]) => sum + amount - (booked[key] ?? 0),
      0
    );
    const countryId = String(b.countryId ?? b._id);
    const resetTarget = resetTargets.get(countryId);
    out.set(countryId, {
      budgetId: String(b._id),
      ...(resetTarget ? { resetTarget } : {}),
      cashLocal: resetTarget ? resetTarget.cashLocal : (b.treasuryCashLocal ?? 0),
      scale,
      bookPrimaryPerTurn: bookPrimarySpendingPerTurn(
        b.spending && { ...b.spending, total: b.spending.total + delta }
      ),
    });
  }
  return out;
}
