import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Corporation, FederalBudget } from "@/lib/db/types";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { assessCharteredBankLevy } from "@/lib/budget/rules/corporateUniversalTaxes";
import type { UniversalTaxReceiptBucket } from "@/lib/budget/rules/universalTaxes";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resolveUniversalTaxesEnabled } from "@/lib/budget/taxSuiteFlag";

export interface CharteredBankLevySweepResult {
  banksAssessed: number;
  countriesAssessed: number;
  totalCollectedByCountryLocal: Record<string, number>;
}

/**
 * Collect the per-turn Bank and Financial Sector Levy (`taxRates.bankLevy`) from
 * active chartered private banks, deducting real cash from `bankCharter.bankCash`
 * (replay-guarded by `bankCharter.lastBankLevyTurn`) and recording aggregate
 * receipts onto `federalBudget.bankLevyCharterReceiptsLocal` for real-plus-background
 * netting in `calculateFederalRevenue`.
 *
 * Treasury cash is credited once downstream via `revenue.bankLevy -> revenue.total`
 * in `treasuryTurn` and `settleResetTreasuryCashTurn`; never increment treasury cash
 * directly here or proceeds would be double-credited.
 */
export async function sweepCharteredBankLevy(
  db: Db,
  turn: number
): Promise<CharteredBankLevySweepResult> {
  const empty: CharteredBankLevySweepResult = {
    banksAssessed: 0,
    countriesAssessed: 0,
    totalCollectedByCountryLocal: {},
  };

  if (!(await resolveUniversalTaxesEnabled(db))) return empty;

  const budgets = await federalBudgetCollection(db)
    .find(
      { "taxRates.bankLevy": { $gt: 0 } },
      { projection: { _id: 1, countryId: 1, "taxRates.bankLevy": 1 } }
    )
    .toArray();

  if (!budgets || budgets.length === 0) return empty;

  const rateByCountry = new Map<string, number>();
  const budgetIdByCountry = new Map<string, string>();
  for (const b of budgets) {
    const rate = b.taxRates?.bankLevy;
    if (b.countryId && typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
      rateByCountry.set(b.countryId, rate);
      budgetIdByCountry.set(b.countryId, String(b._id));
    }
  }
  if (rateByCountry.size === 0) return empty;

  const countryKeys = [...rateByCountry.keys()] as CountryId[];
  const activeBanks = await corporationsCollection(db)
    .find(
      {
        countryId: { $in: countryKeys },
        "bankCharter.status": "active",
      },
      {
        projection: {
          _id: 1,
          countryId: 1,
          "bankCharter.bankCash": 1,
          "bankCharter.totalDeposits": 1,
          "bankCharter.interbankBorrowings": 1,
          "bankCharter.lastBankLevyTurn": 1,
          "bankCharter.lastBankLevyPaid": 1,
          "bankCharter.lastBankLevyCoveredBase": 1,
        },
      }
    )
    .toArray();

  const bankOps: AnyBulkWriteOperation<Corporation>[] = [];
  const now = new Date();

  for (const corp of activeBanks) {
    const charter = corp.bankCharter as
      | {
          bankCash?: number;
          totalDeposits?: number;
          interbankBorrowings?: number;
          lastBankLevyTurn?: number;
          lastBankLevyPaid?: number;
          lastBankLevyCoveredBase?: number;
        }
      | undefined;
    if (!charter || charter.lastBankLevyTurn === turn) continue;
    const ratePct = rateByCountry.get(corp.countryId) ?? 0;
    if (ratePct <= 0) continue;

    const totalLiabilitiesLocal =
      Math.max(0, charter.totalDeposits ?? 0) + Math.max(0, charter.interbankBorrowings ?? 0);
    const bankCashLocal = Math.max(0, charter.bankCash ?? 0);
    const assessed = assessCharteredBankLevy({
      totalLiabilitiesLocal,
      bankCashLocal,
      bankLevyRatePct: ratePct,
      turnsPerYear: TURNS_PER_YEAR,
    });

    if (assessed.coveredBasePerTurnLocal <= 0 && assessed.levyLocal <= 0) continue;

    bankOps.push({
      updateOne: {
        filter: {
          _id: corp._id,
          "bankCharter.status": "active",
          "bankCharter.lastBankLevyTurn": { $ne: turn },
          ...(assessed.levyLocal > 0
            ? { "bankCharter.bankCash": { $gte: assessed.levyLocal } }
            : {}),
        },
        update: {
          ...(assessed.levyLocal > 0
            ? { $inc: { "bankCharter.bankCash": -assessed.levyLocal } }
            : {}),
          $set: {
            "bankCharter.lastBankLevyTurn": turn,
            "bankCharter.lastBankLevyPaid": assessed.levyLocal,
            "bankCharter.lastBankLevyCoveredBase": assessed.coveredBasePerTurnLocal,
            updatedAt: now,
          },
        },
      },
    });
  }

  if (bankOps.length > 0) {
    await corporationsCollection(db).bulkWrite(bankOps);
  }

  // Rebuild receipts strictly from persisted bank settlement records for this
  // turn so retries after partial failure never erase already-charged receipts
  // and concurrent CAS misses are never booked as collected revenue.
  const settledBanks = await corporationsCollection(db)
    .find(
      {
        countryId: { $in: countryKeys },
        "bankCharter.status": "active",
        "bankCharter.lastBankLevyTurn": turn,
      },
      {
        projection: {
          countryId: 1,
          "bankCharter.lastBankLevyPaid": 1,
          "bankCharter.lastBankLevyCoveredBase": 1,
        },
      }
    )
    .toArray();

  const bucketByCountry = new Map<string, UniversalTaxReceiptBucket>();
  for (const corp of settledBanks) {
    const charter = corp.bankCharter as
      | {
          lastBankLevyPaid?: number;
          lastBankLevyCoveredBase?: number;
        }
      | undefined;
    if (!charter) continue;
    const paid =
      typeof charter.lastBankLevyPaid === "number" &&
      Number.isFinite(charter.lastBankLevyPaid) &&
      charter.lastBankLevyPaid > 0
        ? charter.lastBankLevyPaid
        : 0;
    const covered =
      typeof charter.lastBankLevyCoveredBase === "number" &&
      Number.isFinite(charter.lastBankLevyCoveredBase) &&
      charter.lastBankLevyCoveredBase > 0
        ? charter.lastBankLevyCoveredBase
        : 0;
    if (paid <= 0 && covered <= 0) continue;
    const prev = bucketByCountry.get(corp.countryId) ?? {
      receiptsLocal: 0,
      coveredBaseLocal: 0,
      taxableBaseLocal: 0,
      payerCount: 0,
    };
    prev.receiptsLocal += paid;
    prev.coveredBaseLocal += covered;
    prev.taxableBaseLocal += covered;
    prev.payerCount = (prev.payerCount ?? 0) + 1;
    bucketByCountry.set(corp.countryId, prev);
  }

  const budgetOps: AnyBulkWriteOperation<FederalBudget>[] = [];
  const totalCollectedByCountryLocal: Record<string, number> = {};

  for (const [countryId, budgetId] of budgetIdByCountry) {
    const bucket = bucketByCountry.get(countryId) ?? {
      receiptsLocal: 0,
      coveredBaseLocal: 0,
      taxableBaseLocal: 0,
      payerCount: 0,
    };
    totalCollectedByCountryLocal[countryId] = bucket.receiptsLocal;
    budgetOps.push({
      updateOne: {
        filter: { _id: budgetId },
        update: { $set: { bankLevyCharterReceiptsLocal: bucket } },
      },
    });
  }

  if (budgetOps.length > 0) {
    await federalBudgetCollection(db).bulkWrite(budgetOps);
  }

  return {
    banksAssessed: bankOps.length,
    countriesAssessed: budgetOps.length,
    totalCollectedByCountryLocal,
  };
}
