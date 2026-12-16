import type { AnyBulkWriteOperation, Db, UpdateFilter } from "mongodb";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { isDuplicateKeyError } from "@/lib/api/errors";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { tradeHistoryCollection } from "@/lib/db/repositories/tradeHistory";
import { SETTLED_KEYS_CAP } from "@/lib/banking/moneyMove";
import { BankStageBatchGuardMiss } from "@/lib/banking/npcBulkLoanService";
import { checkBalancedTransfer, type ValueLeg } from "@/lib/banking/rules/invariants";
import type { LocRecord } from "@/lib/lineOfCredit/settlement";
import type { Character, TradeHistoryEntry } from "@/lib/db/types";
import {
  executeMarketMakerTrade,
  marketMakerTradeEntry,
  prepareMarketMakerTrade,
  type MarketMakerTradeParams,
} from "./marketMaker";
import { marketReceiptKey, marketMakerReceiptPlan } from "./marketMakerReceipt";

type CouponTrade = MarketMakerTradeParams & { commandId: string; source: "auto_coupon" };
type ReserveTarget = {
  _id: string;
  settledKeys?: string[];
  locReserveCreditRevision?: number;
  pendingLocReserveCredit?: unknown;
};

export async function executeCouponFxWave(db: Db, trades: readonly CouponTrade[]) {
  const replay = async (rows: readonly CouponTrade[]) => {
    const execute = async (trade: CouponTrade) => {
      await executeMarketMakerTrade(db, trade);
    };
    for (const trade of rows) await execute(trade);
  };
  if (trades.length < 2 || boundSession(db) || typeof db.client?.startSession !== "function")
    return replay(trades);

  const keys = trades.map(marketReceiptKey);
  const [characters, receipts] = await Promise.all([
    charactersCollection(db)
      .find(
        { _id: { $in: trades.map(({ characterId }) => characterId) } },
        {
          projection: { "currencyBalances.personal": 1 },
        }
      )
      .toArray(),
    bankMoneyMovesCollection<LocRecord>(db)
      .find({ _id: { $in: keys } }, { projection: { _id: 1 } })
      .toArray(),
  ]);
  if (receipts.length) return replay(trades);

  const byId = new Map(characters.map((character) => [String(character._id), character]));
  const prepared = await Promise.all(
    trades.map(async (trade) => {
      const character = byId.get(String(trade.characterId));
      if (!character) return;
      const opening = character.currencyBalances?.personal?.[trade.fromCurrency];
      const quote = await prepareMarketMakerTrade(db, trade, opening ?? 0);
      if (!quote.success) return;
      const now = new Date();
      const plan = marketMakerReceiptPlan(
        trade,
        {
          fromCountryId: quote.fromCountryId,
          toCountryId: quote.toCountryId,
          spend: quote.spendAmount,
          received: quote.toAmount,
          rate: quote.crossRate,
          fee: quote.spreadFee,
          trade: marketMakerTradeEntry(trade, quote, now),
        },
        now
      );
      const key = marketReceiptKey(trade);
      const flows = plan.effect.flows as ValueLeg[];
      const originalCurrencies = new Set(plan.effect.flows.map(({ currency }) => currency));
      if (
        [...originalCurrencies].some(
          (code) =>
            checkBalancedTransfer(
              flows.filter((_, index) => plan.effect.flows[index]!.currency === code),
              key
            ).length
        )
      )
        return;
      return { trade, plan, key, opening, now };
    })
  );
  if (prepared.some((row) => row === undefined)) return replay(trades);

  const wallets: AnyBulkWriteOperation<Character>[] = [];
  const reserves: AnyBulkWriteOperation<ReserveTarget>[] = [];
  const history: TradeHistoryEntry[] = [];
  const aliases: LocRecord[] = [];
  for (const { trade, plan, key, opening, now } of prepared as NonNullable<
    (typeof prepared)[number]
  >[]) {
    const records = plan.extraRecords!;
    const outcome = { status: "delivered" };
    const outcomes: Record<string, typeof outcome> = { character: outcome };
    wallets.push({
      updateOne: {
        filter: {
          _id: trade.characterId,
          pendingLocSettlement: { $exists: false },
          [`currencyBalances.personal.${trade.fromCurrency}`]: opening,
        },
        update: {
          $inc: { ...plan.effect.walletInc, locSettlementRevision: 1 },
          $set: { updatedAt: now },
          $push: { settledKeys: { $each: [key + ":character"], $slice: -SETTLED_KEYS_CAP } },
        },
      },
    });
    for (const [index, reserve] of plan.effect.reserves.entries()) {
      outcomes[`reserve${index}`] = outcome;
      reserves.push({
        updateOne: {
          filter: { _id: reserve.bankId, pendingLocReserveCredit: { $exists: false } },
          update: {
            $inc: {
              ...reserve.increments,
              locReserveCreditRevision: 1,
            } as UpdateFilter<ReserveTarget>["$inc"],
            $push: {
              settledKeys: { $each: [`${key}:reserve:${index}`], $slice: -SETTLED_KEYS_CAP },
            },
          },
          upsert: reserve.createIfMissing,
        },
      });
    }
    history.push(records[0]!.document as TradeHistoryEntry);
    aliases.push({
      _id: key,
      kind: "line_of_credit",
      turn: trade.turn,
      status: "applied",
      locSettlement: { ...plan, records },
      locSettlementVersion: 2,
      locTargetOutcomes: outcomes,
      legs: plan.effect.flows.map((flow) => ({ ...flow, applied: true })),
      createdAt: now,
      completedAt: now,
      projectionsCompletedAt: now,
    });
  }
  try {
    await withSessionDb(db, async (tx) => {
      await bankMoneyMovesCollection<LocRecord>(tx).insertMany(aliases);
      const credited = await charactersCollection(tx).bulkWrite(wallets, { ordered: true });
      if (credited.matchedCount !== wallets.length) throw new BankStageBatchGuardMiss();
      if (reserves.length) {
        const updated = await centralBanksCollection<ReserveTarget>(tx).bulkWrite(reserves, {
          ordered: true,
        });
        if (updated.matchedCount + updated.upsertedCount !== reserves.length)
          throw new BankStageBatchGuardMiss();
      }
      await tradeHistoryCollection(tx).insertMany(history);
    });
  } catch (error) {
    if (!(error instanceof BankStageBatchGuardMiss) && !isDuplicateKeyError(error)) throw error;
    await replay(trades);
  }
}
