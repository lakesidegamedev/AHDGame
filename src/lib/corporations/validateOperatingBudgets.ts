import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { errorResponse } from "@/lib/api/errors";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { loadValuationFxRates } from "@/lib/currency/corporationCapital";
import { buildSectorCurrencyRestatement } from "@/lib/corporations/queries/corporationDetail/currencyRestatement";
import { computeRevenueRealizationRatio } from "@/lib/corporations/queries/corporationDetail/realizationRatio";
import { sectorDailyRevenueBasis } from "@/lib/corporations/dailyRevenueBasis";
import {
  CEO_SALARY_MAX_REVENUE_MULTIPLE,
  CORP_OVERHEAD_MAX_REVENUE_MULTIPLE,
} from "@/lib/constants/corporations";

export async function validateOperatingBudgets(
  db: Db,
  corporation: Corporation,
  budgets: {
    marketingBudget?: number;
    logisticsBudget?: number;
    rdBudget?: number;
    ceoSalary?: number;
  }
) {
  const { marketingBudget, logisticsBudget, rdBudget, ceoSalary } = budgets;
  if (corporation.imfBailoutActive && ceoSalary !== undefined && ceoSalary > 0) {
    return errorResponse(400, "CEO salary is suspended while IMF restructuring is active.");
  }
  // Enforce 150% overhead cap: combined marketing + logistics + R&D + CEO salary ≤ 1.5× daily revenue.
  // Checked whenever at least one budget field is being set. The cap is $0 for a
  // corp with no gross revenue, so a zero-revenue shell cannot commit positive
  // overhead budgets. A save that does not raise total overhead above what is
  // already stored is still allowed, so a corp that lost revenue can lower or
  // clear its budgets.
  const hasBudgetUpdate =
    marketingBudget !== undefined ||
    logisticsBudget !== undefined ||
    rdBudget !== undefined ||
    ceoSalary !== undefined;
  if (hasBudgetUpdate) {
    const [sectors, fxByCurrency] = await Promise.all([
      corporateSectorsCollection(db)
        .find(
          { corporationId: corporation._id },
          {
            projection: {
              countryId: 1,
              revenue: 1,
              realizedRevenue: 1,
              freightBillingCredit: 1,
              productionPolicyLevel: 1,
            },
          }
        )
        .toArray(),
      loadValuationFxRates(db),
    ]);
    const restatement = buildSectorCurrencyRestatement(corporation, fxByCurrency);
    const revenueRealizationRatio = await computeRevenueRealizationRatio(
      db,
      corporation,
      sectors,
      restatement.toCorpCurrency
    );
    const totalDailyRevenue = sectors.reduce(
      (sum, sector) =>
        sum +
        sectorDailyRevenueBasis(sector, revenueRealizationRatio, restatement.toCorpCurrency)
          .financialRevenueLocal,
      0
    );
    // buildFinancials rounds the same summed basis before the CEO panel uses
    // it, so keep the server boundary identical at fractional currency values.
    const revenueForBudgetCap = Number.isFinite(totalDailyRevenue)
      ? Math.max(0, Math.round(totalDailyRevenue))
      : 0;
    // CEO salary cannot exceed 1.25x daily gross revenue, even at zero
    // revenue (blocks bond-mint to salary drain). Gross revenue excludes
    // bond proceeds and bond coupon income.
    if (ceoSalary !== undefined) {
      const maxCeoSalary = revenueForBudgetCap * CEO_SALARY_MAX_REVENUE_MULTIPLE;
      if (ceoSalary > maxCeoSalary) {
        return errorResponse(
          400,
          `CEO salary cannot exceed 1.25× daily gross revenue ($${Math.round(maxCeoSalary).toLocaleString()}/day). Increase revenue first.`
        );
      }
    }
    const effectiveMarketing = marketingBudget ?? corporation.marketingBudget ?? 0;
    const effectiveLogistics = logisticsBudget ?? corporation.logisticsBudget ?? 0;
    const effectiveRd = rdBudget ?? corporation.rdBudget ?? 0;
    const effectiveSalary = ceoSalary ?? corporation.ceoSalary ?? 0;
    const combined = effectiveMarketing + effectiveLogistics + effectiveRd + effectiveSalary;
    const storedCombined =
      (corporation.marketingBudget ?? 0) +
      (corporation.logisticsBudget ?? 0) +
      (corporation.rdBudget ?? 0) +
      (corporation.ceoSalary ?? 0);
    const overheadCeiling = revenueForBudgetCap * CORP_OVERHEAD_MAX_REVENUE_MULTIPLE;
    if (combined > overheadCeiling && combined > storedCombined) {
      return errorResponse(
        400,
        `Combined operating budgets cannot exceed 150% of daily gross revenue ` +
          `($${Math.round(overheadCeiling).toLocaleString()}/day).` +
          (revenueForBudgetCap <= 0
            ? ` A corporation with no gross revenue cannot set positive operating budgets.`
            : ``)
      );
    }
  }

  return null;
}
