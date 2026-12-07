import { isForexEnabled } from "@/lib/currency/featureFlag";
/**
 * Sell an index fund's bond holdings to the market pool for cash.
 *
 * Used when a fund owes redemptions it cannot pay from cash. Each holding is
 * sold at the pool's bid, largest position first, only as far as the pool can
 * pay (gated debit). Units go back to the pool (`publicFloat`), cash lands on
 * the fund in anchor terms. Nothing is minted: a pool with no cash buys
 * nothing and the redemption waits.
 */

import { ObjectId, type AnyBulkWriteOperation, type Db, type Document } from "mongodb";
import { createHash } from "node:crypto";
import { withSessionDb } from "@/lib/db/sessionDb";
import { indexFundTransactionsCollection } from "@/lib/db/repositories/indexFundTransactions";
import type { Bond, IndexFund } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { corpCapitalToAnchor, loadFxRatesRecord } from "@/lib/currency/corporationCapital";
import {
  bondPoolCurrency,
  debitBondPoolGated,
  loadBondPoolsByCurrency,
  loadBondQuote,
} from "@/lib/bonds/marketPool";
import { emitTx, loadTxThresholds } from "@/lib/financialTxLog/emit";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";

export interface SellFundBondsResult {
  proceedsAnchor: number;
  unitsSold: number;
  bondsTouched: number;
}

function fxFor(rates: Partial<Record<string, number>>, currency: CurrencyCode): number | null {
  const rate = rates[currency];
  return Number.isFinite(rate) && rate! > 0 ? rate! : null;
}

export async function sellFundBondHoldingsForCash(
  db: Db,
  fund: Pick<IndexFund, "_id" | "name" | "quotedNav" | "anchorCurrencyCode">,
  neededAnchor: number,
  now: Date = new Date(),
  options?: {
    /**
     * Game turn stamped on each fund-subject ledger row.
     * When absent the sales still settle but emit no rows.
     */
    turn?: number;
    operationKey?: string;
    /** Preloaded thresholds shared by every sale row in the pass. */
    thresholds?: TxThresholds;
    forexEnabled?: boolean;
    fxRates?: Record<string, number>;
  }
): Promise<SellFundBondsResult> {
  const result: SellFundBondsResult = { proceedsAnchor: 0, unitsSold: 0, bondsTouched: 0 };
  if (!(neededAnchor > 0)) return result;

  const bonds = await bondsCollection(db)
    .find({
      matured: false,
      defaulted: { $ne: true },
      holders: { $elemMatch: { fundId: fund._id } },
    })
    .toArray();
  if (bonds.length === 0) return result;

  const forexEnabled = options?.forexEnabled ?? (await isForexEnabled());
  const fxRates = forexEnabled ? (options?.fxRates ?? (await loadFxRatesRecord(db))) : {};
  const positions = bonds
    .map((bond) => ({
      bond,
      units: bond.holders.find((h) => h.fundId?.toString() === fund._id.toString())?.units ?? 0,
    }))
    .filter((row) => row.units > 0)
    .sort((a, b) => b.units * b.bond.marketPrice - a.units * a.bond.marketPrice);

  // One thresholds read for the whole sale pass; every row below shares it.
  const thresholds =
    options?.turn !== undefined ? (options?.thresholds ?? (await loadTxThresholds(db))) : undefined;

  try {
    return await withSessionDb(db, async (tx) => {
      const pools = await loadBondPoolsByCurrency(tx);
      const receipts = indexFundTransactionsCollection(tx);
      const totals = { ...result };
      const receiptIdFor = (bond: Bond) =>
        new ObjectId(
          createHash("sha256")
            .update(
              `fund-bond-sale:${fund._id}:${bond._id}:${options?.operationKey ?? `${options?.turn ?? now.getTime()}:${neededAnchor}`}`
            )
            .digest("hex")
            .slice(0, 24)
        );
      const [witnessed, openBonds] = await Promise.all([
        receipts
          .find(
            { _id: { $in: positions.map(({ bond }) => receiptIdFor(bond)) } },
            { projection: { amountAnchor: 1, units: 1 } }
          )
          .toArray(),
        bondsCollection(tx)
          .find(
            {
              _id: { $in: positions.map(({ bond }) => bond._id) },
              matured: false,
              defaulted: { $ne: true },
              sovereignMaturityClaim: { $exists: false },
            },
            { projection: { _id: 1, holders: 1 } }
          )
          .toArray(),
      ]);
      const byId = new Map(witnessed.map((receipt) => [String(receipt._id), receipt]));
      const heldInTxByBondId = new Map(
        openBonds.map((openBond) => [
          String(openBond._id),
          openBond.holders.find((h) => h.fundId?.toString() === fund._id.toString())?.units ?? 0,
        ])
      );
      const bondIncOps: AnyBulkWriteOperation<Bond>[] = [];
      const bondPullOps: AnyBulkWriteOperation<Bond>[] = [];
      const receiptDocs: Array<Parameters<typeof receipts.insertOne>[0]> = [];
      const pendingLedgerTxs: Array<{
        ledgerId: ObjectId;
        tx: Parameters<typeof emitTx>[1];
      }> = [];
      const poolDebits = new Map<CurrencyCode, { openingCash: number; total: number }>();
      let newlySoldAnchor = 0;
      let remainingAnchor = neededAnchor;
      for (const { bond, units: held } of positions) {
        if (remainingAnchor <= 0) break;
        const currency = bondPoolCurrency(bond);
        const rate = forexEnabled ? fxFor(fxRates, currency) : 1;
        if (rate == null) continue;
        const quote = await loadBondQuote(tx, bond, { pools });
        if (!(quote.bidPerUnit > 0)) continue;
        const neededLocal = remainingAnchor * rate;
        const wantUnits = Math.min(held, Math.ceil(neededLocal / quote.bidPerUnit));
        const units = Math.min(wantUnits, quote.depthUnitsAtBid);
        if (units <= 0) continue;
        const proceedsLocal = Math.round(units * quote.bidPerUnit * 100) / 100;

        const receiptId = receiptIdFor(bond);
        const ledgerId = new ObjectId(
          createHash("sha256").update(`ledger:${receiptId}`).digest("hex").slice(0, 24)
        );
        const proceedsAnchor = corpCapitalToAnchor(proceedsLocal, currency, rate);
        const prior = byId.get(String(receiptId));
        if (prior) {
          const proceeds = prior.amountAnchor ?? 0;
          remainingAnchor -= proceeds;
          totals.proceedsAnchor += proceeds;
          totals.unitsSold += prior.units ?? 0;
          totals.bondsTouched++;
          continue;
        }
        // A holding and the pool's bid cash cannot disappear without the fund's proceeds.
        const heldInTx = heldInTxByBondId.get(String(bond._id)) ?? 0;
        if (heldInTx < units) continue;
        const pool = pools.get(currency);
        if (!Number.isFinite(proceedsLocal) || proceedsLocal < 0) continue;
        if (pool && proceedsLocal > 0) {
          const pending = poolDebits.get(currency) ?? { openingCash: pool.cashLocal, total: 0 };
          const total = Math.round((pending.total + proceedsLocal) * 100) / 100;
          if (!(pool.cashLocal >= proceedsLocal && pending.openingCash >= total)) continue;
          poolDebits.set(currency, { ...pending, total });
          // Price the next bond against the cash this sale will leave in the pool.
          pool.cashLocal -= proceedsLocal;
        } else if (!pool) {
          const debit = await debitBondPoolGated(tx, currency, proceedsLocal, "salesOut", now);
          if (!debit.ok) continue;
        }
        bondIncOps.push({
          updateOne: {
            filter: {
              _id: bond._id,
              holders: { $elemMatch: { fundId: fund._id, units: { $gte: units } } },
            },
            update: {
              $inc: { "holders.$.units": -units, publicFloat: units },
              $set: { updatedAt: now },
            },
          },
        });
        if (heldInTx - units <= 0) {
          bondPullOps.push({
            updateOne: {
              filter: { _id: bond._id },
              update: {
                $pull: { holders: { fundId: { $eq: fund._id }, units: { $lte: 0 } } },
              },
            },
          });
        }
        newlySoldAnchor += proceedsAnchor;
        receiptDocs.push({
          _id: receiptId,
          fundId: fund._id,
          kind: "bond_sale",
          units,
          amountAnchor: proceedsAnchor,
          navAnchor: fund.quotedNav,
          note: `Sold ${units} bond units (${bond.issuerName ?? "bond"}) to the market for liquidity`,
          createdAt: now,
        });
        if (options?.turn !== undefined) {
          pendingLedgerTxs.push({
            ledgerId,
            tx: {
              type: "bond_sell",
              turn: options.turn,
              createdAt: now,
              subjectType: "fund",
              subjectId: fund._id,
              subjectName: fund.name,
              amount: proceedsAnchor,
              anchorAmount: proceedsAnchor,
              currencyCode: fund.anchorCurrencyCode,
              counterpartyType: "system",
              counterpartyName: bond.issuerName ?? "Bond market",
              meta: {
                bondId: bond._id.toString(),
                units,
                pricePerUnit: quote.bidPerUnit,
                source: "redemption-liquidity",
              },
            },
          });
        }
        remainingAnchor -= proceedsAnchor;
        totals.proceedsAnchor += proceedsAnchor;
        totals.unitsSold += units;
        totals.bondsTouched++;
      }
      for (const [currency, { total }] of poolDebits) {
        const debit = await debitBondPoolGated(tx, currency, total, "salesOut", now);
        if (!debit.ok) throw new Error("Bond pool cash changed during liquidation");
      }
      if (bondIncOps.length > 0) {
        const released = await bondsCollection(tx).bulkWrite(bondIncOps, { ordered: false });
        if (released.modifiedCount !== bondIncOps.length) {
          throw new Error("Bond position changed during sale");
        }
        if (bondPullOps.length > 0) {
          await bondsCollection(tx).bulkWrite(bondPullOps, { ordered: false });
        }
        const paid = await indexFundsCollection<Document>(tx).updateOne(
          { _id: fund._id },
          { $inc: { cashAnchor: newlySoldAnchor }, $set: { updatedAt: now } }
        );
        if (paid.matchedCount !== 1) throw new Error("Fund disappeared during bond sale");
        await receipts.insertMany(receiptDocs);
        for (const pending of pendingLedgerTxs) {
          const emitted = await emitTx(tx, pending.tx, thresholds, { _id: pending.ledgerId });
          if (emitted === "failed") throw new Error("Bond sale witness could not commit");
        }
      }
      return totals;
    });
  } catch (error) {
    const code = (error as { code?: number })?.code;
    if (code === 20 || code === 263 || code === 303) return result;
    throw error;
  }
}
