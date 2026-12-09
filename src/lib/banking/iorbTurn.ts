import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CentralBank } from "@/lib/db/types/centralBank";
import { getCountryIdForCurrency, type CurrencyCode } from "@/lib/constants/currencies";
import { getBankId } from "@/lib/centralBank/helpers";
import { getCashReserves } from "@/lib/banking/rules/balanceSheet";
import {
  computeIorbTurnPayout,
  resolveIorbRatePercent,
} from "@/lib/banking/rules/standingFacilities";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";

export interface IorbTurnSummary {
  banksCredited: number;
  totalInterestPaid: number;
}

/**
 * Pay per-turn Interest on Reserve Balances (IORB) to active chartered banks
 * whose currency central bank has a positive `iorbRate`. Runs as two batched
 * bulkWrites (corporations + centralBanks) using already-loaded docs.
 */
export async function processIorbPayouts(
  db: Db,
  turn: number,
  corps: ReadonlyArray<Pick<Corporation, "_id" | "bankCharter">>,
  cbById: ReadonlyMap<string, Pick<CentralBank, "primeRate" | "iorbRate">>
): Promise<IorbTurnSummary> {
  const corpOps: AnyBulkWriteOperation<Corporation>[] = [];
  const cbTotals = new Map<string, number>();

  for (const corp of corps) {
    const charter = corp.bankCharter;
    if (!charter || charter.status !== "active") continue;
    if (charter.lastIorbTurn === turn) continue;

    const currency = charter.currency as CurrencyCode;
    const cbId = getBankId(getCountryIdForCurrency(currency));
    const cb = cbById.get(cbId);
    if (!cb || typeof cb.iorbRate !== "number" || cb.iorbRate <= 0) continue;

    const effectiveRate = resolveIorbRatePercent(cb.iorbRate, cb.primeRate);
    const cash = getCashReserves(charter);
    const payout = computeIorbTurnPayout(cash, effectiveRate);
    if (payout <= 0) continue;

    corpOps.push({
      updateOne: {
        filter: {
          _id: corp._id,
          "bankCharter.status": "active",
          "bankCharter.lastIorbTurn": { $ne: turn },
        },
        update: {
          $inc: {
            "bankCharter.cashReserves": payout,
            "bankCharter.lastBankingIorbIncome": payout,
            "bankCharter.lastBankingIncome": payout,
          },
          $set: {
            "bankCharter.lastIorbTurn": turn,
            "bankCharter.lastBankingIncomeTurn": turn,
          },
        },
      },
    });
    cbTotals.set(cbId, Math.round(((cbTotals.get(cbId) ?? 0) + payout) * 100) / 100);
  }

  if (corpOps.length === 0) {
    return { banksCredited: 0, totalInterestPaid: 0 };
  }

  const cbOps: AnyBulkWriteOperation<CentralBank>[] = [...cbTotals.entries()].map(
    ([cbId, total]) => ({
      updateOne: {
        filter: { _id: cbId },
        update: {
          $inc: {
            iorbInterestPaidLifetime: total,
            netMoneyCreatedLifetime: total,
          },
        },
      },
    })
  );

  await Promise.all([
    corporationsCollection(db).bulkWrite(corpOps, { ordered: false }),
    centralBanksCollection(db).bulkWrite(cbOps, { ordered: false }),
  ]);

  let totalInterestPaid = 0;
  for (const total of cbTotals.values()) totalInterestPaid += total;
  return {
    banksCredited: corpOps.length,
    totalInterestPaid: Math.round(totalInterestPaid * 100) / 100,
  };
}
