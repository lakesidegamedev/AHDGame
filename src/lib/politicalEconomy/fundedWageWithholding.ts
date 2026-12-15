/**
 * Shell helpers bridging Political Economy V2 real household wage withholding
 * between the funded producer market close and federal/state Treasury ledgers.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { FederalBudget } from "@/lib/db/types/budget";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import type { EconomyResult } from "@/lib/market/producerMarket/settlement";
import type { MoneyMove } from "@/lib/banking/moneyMove";
import {
  computeFundedWageWithholdingClose,
  type WageWithholdingCloseResult,
} from "./rules/householdIncidence";

export interface WageWithholdingMeta {
  collectedByCountry: Record<string, number>;
  federalByCountry: Record<string, number>;
  stateByCountryState: Record<string, Record<string, number>>;
  paid: number;
  shortfall: number;
}

/**
 * Computes real closing wage-withholding transfers from settled `r.labourPaid`
 * on the funded producer market. Mutates `closingCash` in place so downstream
 * close transfers see exact post-tax wallet balances.
 */
export function wageWithholdingAtClose(input: {
  market: EconomyResult;
  preparedSectors: readonly {
    plan: { id: string; labourRecipientAccountId: string };
  }[];
  walletMeta: ReadonlyMap<string, { countryId: string; stateId?: string }>;
  federalBudgets: readonly FederalBudget[];
  stateIncomeTaxByState: ReadonlyMap<string, number>;
  collectorOf: (countryId: string) => string | null;
  closingCash: Map<string, number>;
}): WageWithholdingCloseResult {
  const recipientByPlanId = new Map<string, string>();
  for (const row of input.preparedSectors) {
    recipientByPlanId.set(row.plan.id, row.plan.labourRecipientAccountId);
  }
  const wagesPaidByWalletAnchor = new Map<string, number>();
  for (const producer of input.market.producers) {
    if (!(producer.labourPaid > 0)) continue;
    const walletId = recipientByPlanId.get(producer.id);
    if (!walletId) continue;
    wagesPaidByWalletAnchor.set(
      walletId,
      (wagesPaidByWalletAnchor.get(walletId) ?? 0) + producer.labourPaid
    );
  }
  const federalRatesByCountry = new Map<string, { incomeTaxPct: number; payrollTaxPct: number }>();
  for (const b of input.federalBudgets) {
    const countryId = String(b.countryId);
    federalRatesByCountry.set(countryId, {
      incomeTaxPct: b.taxRates?.incomeTaxMiddle ?? b.taxRates?.incomeTax ?? 0,
      payrollTaxPct: b.taxRates?.payrollTax ?? 0,
    });
  }
  return computeFundedWageWithholdingClose({
    wagesPaidByWalletAnchor,
    walletMeta: input.walletMeta,
    federalRatesByCountry,
    stateIncomeTaxByState: input.stateIncomeTaxByState,
    collectorOf: input.collectorOf,
    closingCash: input.closingCash,
  });
}

/**
 * Records this turn's real federal wage-withholding receipts on each credited
 * `federalBudget` so `collectFiscalTaxes` nets them cleanly with zero double taxation.
 */
export async function recordWageWithholdingReceipts(
  db: Db,
  turn: number,
  moves: readonly MoneyMove[],
  budgetIds?: ReadonlyMap<string, string>
): Promise<void> {
  const withheld = moves.filter((m) => m.kind === "producer_wage_withholding_treasury");
  if (withheld.length === 0) return;
  const ops: AnyBulkWriteOperation<FederalBudget>[] = [];
  for (const move of withheld) {
    const credit = move.legs.find((l) => l.kind === "credit");
    const id =
      credit?.collection === "resetNationalTreasuries"
        ? budgetIds?.get(String(credit.filter?._id))
        : credit?.filter?._id;
    if (typeof id !== "string" || !credit || !(credit.amount > 0)) continue;
    ops.push({
      updateOne: {
        filter: { _id: id },
        update: {
          $set: {
            wageWithholdingReceiptsLocal: {
              amountLocal: credit.amount,
              turn,
            },
          },
        },
      },
    });
  }
  if (ops.length === 0) return;
  await (await getFederalBudgetCollection(db)).bulkWrite(ops, { ordered: false });
}
