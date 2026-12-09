import { createHash } from "node:crypto";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { corpCapitalToAnchor, loadFxRatesRecord } from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { indexFundTransactionsCollection } from "@/lib/db/repositories/indexFundTransactions";
import type { Bond } from "@/lib/db/types/bond";
import type { BondMarketPool } from "@/lib/db/types/bondMarketPool";
import type { IndexFund } from "@/lib/db/types/indexFund";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import { emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { bondPoolCurrency, loadBondQuote } from "@/lib/bonds/marketPool";
import { currentBondPoolLedgerContext, witnessBondPoolCash } from "@/lib/bonds/marketPoolLedger";

export interface SellFundBondsResult {
  proceedsAnchor: number;
  unitsSold: number;
  bondsTouched: number;
}

export type RedemptionBond = Pick<
  Bond,
  | "_id"
  | "currencyCode"
  | "countryId"
  | "marketPrice"
  | "issuerName"
  | "issuerType"
  | "publicFloat"
  | "totalIssued"
  | "defaulted"
  | "sovereignMaturityClaim"
> & { holders: Array<Pick<Bond["holders"][number], "fundId" | "units">> };

export const REDEMPTION_BOND_PROJECTION = {
  _id: 1,
  currencyCode: 1,
  countryId: 1,
  marketPrice: 1,
  issuerName: 1,
  issuerType: 1,
  publicFloat: 1,
  totalIssued: 1,
  defaulted: 1,
  sovereignMaturityClaim: 1,
  "holders.fundId": 1,
  "holders.units": 1,
} as const;

type Fund = Pick<IndexFund, "_id" | "name" | "quotedNav" | "anchorCurrencyCode">;
type SellOptions = {
  turn?: number;
  operationKey?: string;
  thresholds?: TxThresholds;
  forexEnabled?: boolean;
  fxRates?: Partial<Record<string, number>>;
  turnLengthMinutes?: number;
  bonds?: readonly RedemptionBond[];
};

export type FundBondSaleRequest = {
  fund: Fund;
  neededAnchor: number;
  now: Date;
  options?: SellOptions;
};

type PreparedSale = FundBondSaleRequest & {
  positions: Array<{ bond: RedemptionBond; units: number; receiptId: ObjectId }>;
};

const emptyResult = (): SellFundBondsResult => ({
  proceedsAnchor: 0,
  unitsSold: 0,
  bondsTouched: 0,
});
const roundCents = (amount: number) => Math.round(amount * 100) / 100;

export class BondSaleGuardMiss extends Error {}

async function prepareSale(db: Db, request: FundBondSaleRequest): Promise<PreparedSale> {
  const { fund, neededAnchor, now, options } = request;
  if (!(neededAnchor > 0)) return { ...request, positions: [] };
  const bonds =
    options?.bonds ??
    (neededAnchor > 0
      ? await bondsCollection<RedemptionBond>(db)
          .find(
            {
              matured: false,
              defaulted: { $ne: true },
              holders: { $elemMatch: { fundId: fund._id } },
            },
            { projection: REDEMPTION_BOND_PROJECTION }
          )
          .toArray()
      : []);
  const positions = bonds
    .map((bond) => ({
      bond,
      units: bond.holders.find((holder) => holder.fundId?.equals(fund._id))?.units ?? 0,
      receiptId: new ObjectId(
        createHash("sha256")
          .update(
            `fund-bond-sale:${fund._id}:${bond._id}:${options?.operationKey ?? `${options?.turn ?? now.getTime()}:${neededAnchor}`}`
          )
          .digest("hex")
          .slice(0, 24)
      ),
    }))
    .filter((row) => row.units > 0)
    .sort((a, b) => b.units * b.bond.marketPrice - a.units * a.bond.marketPrice);
  return { ...request, positions };
}

export async function sellFundBondHoldingsForCash(
  db: Db,
  fund: Fund,
  neededAnchor: number,
  now = new Date(),
  options?: SellOptions
): Promise<SellFundBondsResult> {
  try {
    const [result] = await sellBondHoldingsAcrossFundsInTransaction(db, [
      { fund, neededAnchor, now, options },
    ]);
    return result!;
  } catch (error) {
    const code = (error as { code?: number })?.code;
    if (code === 20 || code === 263 || code === 303) return emptyResult();
    if (!(error instanceof BondSaleGuardMiss) || boundSession(db) || !options?.bonds) throw error;
    return sellFundBondHoldingsForCash(db, fund, neededAnchor, now, {
      ...options,
      bonds: undefined,
    });
  }
}

/** Quote in fund order against the remaining cash in each shared currency pool. */
export async function sellBondHoldingsAcrossFundsInTransaction(
  db: Db,
  requests: readonly FundBondSaleRequest[]
): Promise<SellFundBondsResult[]> {
  const prepared = await Promise.all(requests.map((request) => prepareSale(db, request)));
  const positions = prepared.flatMap((row) => row.positions);
  if (!positions.length) return requests.map(emptyResult);

  const first = prepared[0]!.options;
  const forexEnabled = first?.forexEnabled ?? (await isForexEnabled());
  const withLedger = prepared.some(({ options }) => options?.turn !== undefined);
  const [fxRates, thresholds, turnLengthMinutes, poolLedger] = await Promise.all([
    forexEnabled ? (first?.fxRates ?? loadFxRatesRecord(db)) : {},
    withLedger ? (first?.thresholds ?? loadTxThresholds(db)) : undefined,
    withLedger ? (first?.turnLengthMinutes ?? loadTurnLengthMinutes(db)) : undefined,
    currentBondPoolLedgerContext(db),
  ]);
  const ledgerOptions = {
    turnLengthMinutes,
    ratesByCurrency: new Map(
      Object.entries(fxRates).flatMap(([currency, rate]) =>
        rate === undefined ? [] : [[currency, rate] as const]
      )
    ),
  };
  const currencies = [...new Set(positions.map(({ bond }) => bondPoolCurrency(bond)))];
  const bondIds = [...new Map(positions.map(({ bond }) => [String(bond._id), bond._id])).values()];
  return withSessionDb(db, async (tx) => {
    const receiptStore = indexFundTransactionsCollection(tx);
    const poolRows = await bondMarketPoolsCollection(tx)
      .find(
        { _id: { $in: currencies } },
        { projection: { cashLocal: 1, targetCashLocal: 1, appetiteByCountry: 1 } }
      )
      .toArray();
    const witnessed = await receiptStore
      .find(
        { _id: { $in: positions.map(({ receiptId }) => receiptId) } },
        { projection: { amountAnchor: 1, units: 1 } }
      )
      .toArray();
    const openBonds = await bondsCollection<RedemptionBond>(tx)
      .find(
        {
          _id: { $in: bondIds },
          matured: false,
          defaulted: { $ne: true },
          sovereignMaturityClaim: { $exists: false },
        },
        {
          projection: {
            "holders.fundId": 1,
            "holders.units": 1,
            marketPrice: 1,
            currencyCode: 1,
            countryId: 1,
            issuerType: 1,
          },
        }
      )
      .toArray();
    const byId = new Map(witnessed.map((receipt) => [String(receipt._id), receipt]));
    const openById = new Map(openBonds.map((bond) => [String(bond._id), bond]));
    const pools = new Map(poolRows.map((pool) => [pool._id as CurrencyCode, pool]));
    const bondIncOps: AnyBulkWriteOperation<Bond>[] = [];
    const bondPullOps: AnyBulkWriteOperation<Bond>[] = [];
    const fundOps: AnyBulkWriteOperation<IndexFund>[] = [];
    const receiptDocs: Array<Parameters<typeof receiptStore.insertOne>[0]> = [];
    const entries: TxInput[] = [];
    const poolDebits = new Map<CurrencyCode, { openingCash: number; total: number; now: Date }>();
    const results: SellFundBondsResult[] = [];
    for (const { fund, neededAnchor, now, options, positions: fundPositions } of prepared) {
      const totals = emptyResult();
      let remainingAnchor = neededAnchor;
      let newlySoldAnchor = 0;
      for (const { bond, units: held, receiptId } of fundPositions) {
        if (remainingAnchor <= 0) break;
        const prior = byId.get(String(receiptId));
        if (prior) {
          const proceeds = prior.amountAnchor ?? 0;
          remainingAnchor -= proceeds;
          totals.proceedsAnchor += proceeds;
          totals.unitsSold += prior.units ?? 0;
          totals.bondsTouched++;
          continue;
        }
        const current = openById.get(String(bond._id));
        if (!current) continue;
        const currency = bondPoolCurrency(bond);
        const pool = pools.get(currency);
        const rate = forexEnabled ? fxRates[currency] : 1;
        if (!pool || !rate || !Number.isFinite(rate) || rate <= 0) continue;
        if (
          current.marketPrice !== bond.marketPrice ||
          bondPoolCurrency(current) !== currency ||
          current.issuerType !== bond.issuerType
        )
          throw new BondSaleGuardMiss("Bond quote changed during sale");
        const quote = await loadBondQuote(tx, bond, { pools });
        if (!(quote.bidPerUnit > 0)) continue;
        const units = Math.min(
          held,
          Math.ceil((remainingAnchor * rate) / quote.bidPerUnit),
          quote.depthUnitsAtBid
        );
        if (!Number.isSafeInteger(units) || units <= 0) continue;
        const heldInTx =
          current.holders.find((holder) => holder.fundId?.equals(fund._id))?.units ?? 0;
        if (heldInTx !== held && (prepared.length > 1 || options?.bonds))
          throw new BondSaleGuardMiss("Bond position changed during sale");
        if (heldInTx < units) continue;
        const proceedsLocal = roundCents(units * quote.bidPerUnit);
        const proceedsAnchor = corpCapitalToAnchor(proceedsLocal, currency, rate);
        if (
          !Number.isFinite(proceedsLocal) ||
          proceedsLocal <= 0 ||
          !Number.isFinite(proceedsAnchor)
        )
          continue;
        const pending = poolDebits.get(currency) ?? { openingCash: pool.cashLocal, total: 0, now };
        const total = roundCents(pending.total + proceedsLocal);
        if (pool.cashLocal < proceedsLocal || pending.openingCash < total) continue;
        poolDebits.set(currency, { ...pending, total, now });
        pool.cashLocal -= proceedsLocal;
        bondIncOps.push({
          updateOne: {
            filter: {
              _id: bond._id,
              matured: false,
              defaulted: { $ne: true },
              sovereignMaturityClaim: { $exists: false },
              holders: { $elemMatch: { fundId: fund._id, units: heldInTx } },
            },
            update: {
              $inc: { "holders.$.units": -units, publicFloat: units },
              $set: { updatedAt: now },
            },
          },
        });
        if (heldInTx === units) {
          bondPullOps.push({
            updateOne: {
              filter: { _id: bond._id },
              update: { $pull: { holders: { fundId: { $eq: fund._id }, units: { $lte: 0 } } } },
            },
          });
        }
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
        if (options?.turn !== undefined)
          entries.push({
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
              bondId: String(bond._id),
              units,
              pricePerUnit: quote.bidPerUnit,
              source: "redemption-liquidity",
            },
          });
        newlySoldAnchor += proceedsAnchor;
        remainingAnchor -= proceedsAnchor;
        totals.proceedsAnchor += proceedsAnchor;
        totals.unitsSold += units;
        totals.bondsTouched++;
      }
      if (newlySoldAnchor > 0)
        fundOps.push({
          updateOne: {
            filter: { _id: fund._id },
            update: { $inc: { cashAnchor: newlySoldAnchor }, $set: { updatedAt: now } },
          },
        });
      results.push(totals);
    }
    if (!bondIncOps.length) return results;
    const poolOps: AnyBulkWriteOperation<BondMarketPool>[] = [...poolDebits].map(
      ([currency, { openingCash, total, now }]) => ({
        updateOne: {
          filter: { _id: currency, cashLocal: openingCash },
          update: {
            $inc: { cashLocal: -total, "lifetime.salesOut": total },
            $set: { updatedAt: now },
          },
        },
      })
    );
    const debited = await bondMarketPoolsCollection(tx).bulkWrite(poolOps);
    if (debited.matchedCount !== poolOps.length)
      throw new BondSaleGuardMiss("Bond pool cash changed during liquidation");
    const released = await bondsCollection(tx).bulkWrite(bondIncOps, { ordered: true });
    if (released.modifiedCount !== bondIncOps.length)
      throw new BondSaleGuardMiss("Bond position changed during sale");
    if (bondPullOps.length) await bondsCollection(tx).bulkWrite(bondPullOps, { ordered: true });
    const paid = await indexFundsCollection(tx).bulkWrite(fundOps);
    if (paid.matchedCount !== fundOps.length)
      throw new BondSaleGuardMiss("Fund disappeared during bond sale");
    await receiptStore.insertMany(receiptDocs);
    if (thresholds && entries.length) await emitTxBulk(tx, entries, thresholds, ledgerOptions);
    for (const [currency, { total, now }] of poolDebits)
      await witnessBondPoolCash(tx, currency, -total, "salesOut", now, {
        ledgerContext: poolLedger,
      });
    return results;
  });
}
