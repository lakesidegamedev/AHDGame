/**
 * Wind-up distributions pay corporate investors in their own cash currency.
 * Holder currencies are read together and payouts and witnesses are batched.
 */
import { ObjectId, type Db } from "mongodb";
import type { IndexFund, IndexFundPosition, IndexFundTransaction } from "@/lib/db/types/indexFund";
import {
  anchorToCorpLiquidCapital,
  loadFxRatesRecord,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { escheatUnclaimedFundCash } from "./unclaimedResidual";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundTransactionsCollection } from "@/lib/db/repositories/indexFundTransactions";

export async function payCorporateWindUpHolders(
  db: Db,
  fund: IndexFund,
  positions: IndexFundPosition[],
  finalNav: number,
  turn: number,
  now: Date
) {
  const corporatePositions = positions.filter(
    (p) => p.holderKind === "corporation" && p.corporationId && p.units > 0
  );
  if (!corporatePositions.length) return { holdersPaid: 0, distributedAnchor: 0 };
  const corporations = await corporationsCollection(db)
    .find(
      { _id: { $in: corporatePositions.map((p) => p.corporationId!) } },
      { projection: { liquidCurrencyCode: 1, countryId: 1 } }
    )
    .toArray();
  const byId = new Map(corporations.map((c) => [c._id.toString(), c]));
  const forex = await isForexEnabled();
  const rates = forex ? await loadFxRatesRecord(db) : {};
  const operations: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update: { $inc: { liquidCapital: number }; $set: { updatedAt: Date } };
    };
  }> = [];
  const transactions: IndexFundTransaction[] = [];
  let distributedAnchor = 0;
  for (const position of corporatePositions) {
    const corp = byId.get(position.corporationId!.toString());
    const amountAnchor =
      fund.seedAccounting === "paid_units"
        ? position.units * finalNav
        : Math.floor(position.units * finalNav);
    if (amountAnchor <= 0) continue;
    if (!corp) {
      // The corporation was deleted without clearing its fund position. That
      // slice has no owner to pay, so escheat it like any other unowned cash
      // rather than rolling back every other holder's payout.
      const escheated = await escheatUnclaimedFundCash(
        db,
        fund,
        amountAnchor,
        turn,
        now,
        "corporate_holder_missing",
        { corporationId: position.corporationId }
      );
      if (escheated) distributedAnchor += amountAnchor;
      continue;
    }
    const currency = resolveCorpLiquidCurrencyCode(corp);
    const rate = forex && currency ? rates[currency] : 1;
    if (!rate || !Number.isFinite(rate) || rate <= 0)
      throw new Error("Corporate payout exchange rate unavailable");
    operations.push({
      updateOne: {
        filter: { _id: corp._id },
        update: {
          $inc: { liquidCapital: anchorToCorpLiquidCapital(amountAnchor, corp, rate) },
          $set: { updatedAt: now },
        },
      },
    });
    transactions.push({
      _id: new ObjectId(),
      fundId: fund._id,
      corporationId: corp._id,
      holderKind: "corporation",
      kind: "wind_up_distribution",
      turn,
      units: position.units,
      amountAnchor,
      note: `Wind-up distribution from ${fund.name}`,
      createdAt: now,
    });
    distributedAnchor += amountAnchor;
  }
  if (operations.length) {
    const credited = await corporationsCollection(db).bulkWrite(operations);
    if (credited.matchedCount !== operations.length)
      throw new Error("Corporate fund payout failed");
    await indexFundTransactionsCollection(db).insertMany(transactions);
  }
  return { holdersPaid: operations.length, distributedAnchor };
}
