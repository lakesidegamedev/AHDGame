import { runInLanes } from "@/lib/turn/settlementLanes";
/**
 * Redemption liquidity: sell fund-held shares back to issuer public float so
 * NPPs, other funds, and players can absorb them (mirror of absorption buys).
 */

import { randomUUID } from "node:crypto";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { ObjectId, type AnyBulkWriteOperation, type ClientSession, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { IndexFundHolding, IndexFundTransaction } from "@/lib/db/types/indexFund";
import type { ShareTradeHistory } from "@/lib/db/types/shareTradeHistory";
import {
  isOrderFlowPriceEligible,
  resolveShareExecutionPrice,
} from "@/lib/corporations/marketExecution";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import {
  equityPoolCurrency,
  loadEquityQuote,
  readEquityPool,
  loadEquityPoolsByCurrency,
} from "@/lib/equities/marketPool";
import type { EquityMarketPool } from "@/lib/db/types/equityMarketPool";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
  shareTradeAnchorValue,
} from "@/lib/currency/corporationCapital";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import {
  fundSettlementDb,
  claimFundFloatPlan,
  settleFundFloatPlan,
  reverseCompletedFundFloatPlan,
  type SettlementFund,
} from "./fundFloatSettlement";
import {
  prepareFundFloatTrade,
  applyFundFloatPoolCash,
  loadFloatAuditContext,
  type FloatAuditContext,
} from "./fundFloatTradePlan";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { equityMarketPoolsCollection } from "@/lib/db/repositories/equityMarketPools";
import { indexFundTransactionsCollection } from "@/lib/db/repositories/indexFundTransactions";
import { shareTradeHistoryCollection } from "@/lib/db/repositories/shareTradeHistory";
import { emitTxBulk, type TxInput } from "@/lib/financialTxLog/emit";
import { stageTurnFinancialLog } from "@/lib/turn/bondTurnLedger";
import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";
import { quoteFloatCustody } from "./rules/floatCustody";
import { splitEquityPoolCashLeg } from "./rules/equityPoolCashLegs";

export type HoldingSaleInput = {
  corporationId: ObjectId;
  shares: number;
  pricePerShareAnchor: number;
  /** Finite currency-pool bid depth available for this holding right now. */
  maxShares?: number;
};

export type HoldingSalePlan = HoldingSaleInput & {
  sharesToSell: number;
  proceedsAnchor: number;
};

/** Plan proportional share sales to raise up to `cashNeededAnchor` (round down). */
export function planProportionalHoldingsSale(
  holdings: HoldingSaleInput[],
  cashNeededAnchor: number
): HoldingSalePlan[] {
  if (!Number.isFinite(cashNeededAnchor) || cashNeededAnchor <= 0) return [];

  const eligible = holdings.filter(
    (h) => h.shares > 0 && Number.isFinite(h.pricePerShareAnchor) && h.pricePerShareAnchor > 0
  );
  if (eligible.length === 0) return [];

  const sellableShares = (h: HoldingSaleInput) =>
    Math.max(0, Math.min(Math.floor(h.shares), h.maxShares ?? Number.MAX_SAFE_INTEGER));
  const totalValue = eligible.reduce(
    (sum, h) => sum + sellableShares(h) * h.pricePerShareAnchor,
    0
  );
  if (totalValue <= 0) return [];

  if (cashNeededAnchor >= totalValue) {
    return eligible.map((h) => ({
      ...h,
      sharesToSell: sellableShares(h),
      proceedsAnchor: sellableShares(h) * h.pricePerShareAnchor,
    }));
  }

  const plans: HoldingSalePlan[] = [];
  let remainingCash = cashNeededAnchor;

  const targets = eligible.map((h) => ({
    ...h,
    holdingValue: sellableShares(h) * h.pricePerShareAnchor,
    targetProceeds: (cashNeededAnchor * sellableShares(h) * h.pricePerShareAnchor) / totalValue,
  }));

  const soldByCorp = new Map<string, number>();

  for (const target of targets) {
    const sharesToSell = Math.min(
      sellableShares(target),
      Math.floor(target.targetProceeds / target.pricePerShareAnchor)
    );
    if (sharesToSell <= 0) continue;
    const proceedsAnchor = sharesToSell * target.pricePerShareAnchor;
    plans.push({
      corporationId: target.corporationId,
      shares: target.shares,
      pricePerShareAnchor: target.pricePerShareAnchor,
      sharesToSell,
      proceedsAnchor,
    });
    soldByCorp.set(target.corporationId.toString(), sharesToSell);
    remainingCash -= proceedsAnchor;
  }

  // Assign remainder one share at a time (largest holdings first).
  const byValue = [...eligible].sort(
    (a, b) => sellableShares(b) * b.pricePerShareAnchor - sellableShares(a) * a.pricePerShareAnchor
  );

  while (remainingCash > 0) {
    let assigned = false;
    for (const holding of byValue) {
      const key = holding.corporationId.toString();
      const alreadySold = soldByCorp.get(key) ?? 0;
      const remainingShares = sellableShares(holding) - alreadySold;
      if (remainingShares <= 0) continue;
      if (holding.pricePerShareAnchor > remainingCash + 1e-9) continue;

      const existing = plans.find((p) => p.corporationId.toString() === key);
      if (existing) {
        existing.sharesToSell += 1;
        existing.proceedsAnchor += holding.pricePerShareAnchor;
        soldByCorp.set(key, existing.sharesToSell);
      } else {
        plans.push({
          corporationId: holding.corporationId,
          shares: holding.shares,
          pricePerShareAnchor: holding.pricePerShareAnchor,
          sharesToSell: 1,
          proceedsAnchor: holding.pricePerShareAnchor,
        });
        soldByCorp.set(key, 1);
      }
      remainingCash -= holding.pricePerShareAnchor;
      assigned = true;
      break;
    }
    if (!assigned) break;
  }

  return plans.filter((p) => p.sharesToSell > 0);
}

export function updateHoldingAfterSale(
  holdings: IndexFundHolding[],
  corporationId: ObjectId,
  sharesSold: number,
  sharePriceAnchor: number
): IndexFundHolding[] {
  return holdings
    .map((h) => {
      if (h.corporationId.toString() !== corporationId.toString()) return h;
      const newShares = h.shares - sharesSold;
      if (newShares <= 0) return null;
      return {
        ...h,
        shares: newShares,
        lastValueAnchor: newShares * sharePriceAnchor,
      };
    })
    .filter((h): h is IndexFundHolding => h !== null);
}

export type SellHoldingsForRedemptionResult = {
  cashRaisedAnchor: number;
  sharesSold: number;
  salesExecuted: number;
  /** Standalone-only economic reversal for completed sales, in reverse order. */
  undo?: () => Promise<void>;
};

export type CorpQuoteRow = Pick<
  Corporation,
  | "_id"
  | "name"
  | "sharePrice"
  | "fundamentalSharePrice"
  | "publicFloat"
  | "totalShares"
  | "liquidCurrencyCode"
  | "countryId"
  | "shareBuybackMode"
>;

/**
 * Sell fund holdings into public float until `cashNeededAnchor` is raised or
 * sales are exhausted (issuer treasury may block individual corps).
 */
type EquitySaleBatchInput = {
  cashNeededAnchor: number;
  turn: number;
  fxByCurrency: ReadonlyMap<CurrencyCode, number>;
  audit: FloatAuditContext;
  note: string;
};

export type QueuedEquitySale = {
  fund: SettlementFund;
  plan: HoldingSalePlan[];
  corps: ReadonlyMap<string, CorpQuoteRow>;
  input: EquitySaleBatchInput;
};

export async function sellFundHoldingsForRedemptionCash(
  db: Db,
  fund: SettlementFund,
  cashNeededAnchor: number,
  options?: {
    session?: ClientSession;
    note?: string;
    corporationIds?: import("mongodb").ObjectId[];
    corps?: readonly CorpQuoteRow[];
    equityPools?: Map<CurrencyCode, EquityMarketPool>;
    fxByCurrency?: ReadonlyMap<CurrencyCode, number>;
    audit?: FloatAuditContext;
    turn?: number;
    batchQueuedSales?: boolean;
    queuedSaleSink?: QueuedEquitySale[];
  }
): Promise<SellHoldingsForRedemptionResult> {
  if (!Number.isFinite(cashNeededAnchor) || cashNeededAnchor <= 0 || fund.holdings.length === 0) {
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }

  const filterSet = options?.corporationIds
    ? new Set(options.corporationIds.map((id) => id.toString()))
    : null;
  const holdingsToSell = filterSet
    ? fund.holdings.filter((h) => filterSet.has(h.corporationId.toString()))
    : fund.holdings;
  if (holdingsToSell.length === 0) {
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }

  const corpIds = holdingsToSell.map((h) => h.corporationId);
  const settlementDb = fundSettlementDb(db, options?.session);
  const loadCorps = () =>
    options?.corps ??
    corporationsCollection<CorpQuoteRow>(settlementDb)
      .find({ _id: { $in: corpIds } })
      .project<CorpQuoteRow>({
        _id: 1,
        name: 1,
        sharePrice: 1,
        fundamentalSharePrice: 1,
        publicFloat: 1,
        totalShares: 1,
        liquidCurrencyCode: 1,
        countryId: 1,
        shareBuybackMode: 1,
      })
      .toArray();
  const loadPools = () => options?.equityPools ?? loadEquityPoolsByCurrency(settlementDb);
  const loadAudit = () => options?.audit ?? loadFloatAuditContext(settlementDb, options?.session);
  const loadFx = () => options?.fxByCurrency ?? loadFxRatesByCurrency(settlementDb);
  const [corps, pools, audit, fxByCurrency] =
    options?.session || boundSession(settlementDb)
      ? [await loadCorps(), await loadPools(), await loadAudit(), await loadFx()]
      : await Promise.all([loadCorps(), loadPools(), loadAudit(), loadFx()]);
  const corpMap = new Map(corps.map((c) => [c._id.toString(), c]));
  const quoteHolding = async (holding: IndexFundHolding) => {
    const id = holding.corporationId.toString();
    const corp = corpMap.get(id);
    if (!corp) return undefined;
    const pool = pools.get(equityPoolCurrency(corp));
    const cashLocal = pool?.cashLocal;
    const quote = await loadEquityQuote(settlementDb, corp, { pools });
    return { holding, corp, quote, cashLocal };
  };
  const quotes = await Promise.all(holdingsToSell.map(quoteHolding));
  const quoteByCorp = new Map<string, NonNullable<(typeof quotes)[number]>>();
  const pricedHoldings: HoldingSaleInput[] = [];
  for (const priced of quotes) {
    if (!priced) continue;
    const { holding, corp, quote } = priced;
    quoteByCorp.set(holding.corporationId.toString(), priced);
    const executionPrice = quote.bidPriceLocal;
    if (!Number.isFinite(executionPrice) || executionPrice <= 0) continue;
    const fxRate = fxRateForCorpFromMap(corp, fxByCurrency);
    const pricePerShareAnchor = shareTradeAnchorValue(
      1,
      { ...corp, sharePrice: executionPrice },
      fxRate
    );
    if (!Number.isFinite(pricePerShareAnchor) || pricePerShareAnchor <= 0) continue;
    pricedHoldings.push({
      corporationId: holding.corporationId,
      shares: holding.shares,
      pricePerShareAnchor,
      maxShares: quote.active ? quote.bidDepthShares : undefined,
    });
  }

  const plan = filterSet
    ? pricedHoldings.map((h) => ({
        ...h,
        sharesToSell: Math.min(Math.floor(h.shares), h.maxShares ?? Number.MAX_SAFE_INTEGER),
        proceedsAnchor:
          Math.min(Math.floor(h.shares), h.maxShares ?? Number.MAX_SAFE_INTEGER) *
          h.pricePerShareAnchor,
      }))
    : planProportionalHoldingsSale(pricedHoldings, cashNeededAnchor);
  if (plan.length === 0) {
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }

  let settlementGeneration = fund.floatSettlementGeneration ?? 0;
  let cashRaisedAnchor = 0;
  let sharesSold = 0;
  let salesExecuted = 0;
  const saleUndos: Array<() => Promise<void>> = [];
  const turn = options?.turn ?? (await getCurrentTurn(settlementDb));
  const request = {
    fund,
    plan,
    corps: corpMap,
    input: {
      cashNeededAnchor,
      turn,
      fxByCurrency,
      audit,
      note: options?.note ?? "Redemption liquidity",
    },
  };
  if (options?.queuedSaleSink) {
    options.queuedSaleSink.push(request);
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }
  if (
    options?.batchQueuedSales &&
    !options.session &&
    !boundSession(db) &&
    typeof db.client?.startSession === "function" &&
    plan.length > 1
  ) {
    const batched = await sellQueuedEquityWave(db, [request], pools);
    if (batched) return batched.get(String(fund._id))!;
  }

  const loadGeneration = async () => {
    const current = await indexFundsCollection<SettlementFund>(settlementDb).findOne(
      { _id: fund._id },
      { projection: { floatSettlementGeneration: 1 } }
    );
    return current?.floatSettlementGeneration;
  };
  for (const sale of plan) {
    if (cashRaisedAnchor >= cashNeededAnchor) break;

    const corp = corpMap.get(sale.corporationId.toString());
    if (!corp || !Number.isFinite(sale.sharesToSell) || sale.sharesToSell <= 0) continue;

    const saleResult = await executeOneHoldingSale(db, fund, corp, sale, turn, {
      session: options?.session,
      note: options?.note,
      fxByCurrency,
      pools,
      pricing: quoteByCorp.get(sale.corporationId.toString()),
      audit,
      expectedGeneration: settlementGeneration,
    });
    if (!saleResult || !("proceedsAnchor" in saleResult)) {
      // A compensated sale already knows the generation its claim consumed.
      settlementGeneration =
        saleResult?.settlementGeneration ?? (await loadGeneration()) ?? settlementGeneration;
      continue;
    }

    cashRaisedAnchor += saleResult.proceedsAnchor;
    sharesSold += sale.sharesToSell;
    salesExecuted++;
    settlementGeneration = saleResult.settlementGeneration;
    if (saleResult.undo) saleUndos.push(saleResult.undo);
  }

  return {
    cashRaisedAnchor,
    sharesSold,
    salesExecuted,
    ...(saleUndos.length > 0 && !options?.session
      ? {
          undo: async () => {
            const errors: unknown[] = [];
            for (const revert of saleUndos.reverse()) {
              try {
                await revert();
              } catch (error) {
                errors.push(error);
              }
            }
            if (errors.length > 0) {
              throw new AggregateError(
                errors,
                "One or more redemption liquidity sales could not be reversed"
              );
            }
          },
        }
      : {}),
  };
}

class EquitySaleGuardMiss extends Error {}

export async function sellQueuedEquityWaves(
  db: Db,
  requests: readonly QueuedEquitySale[],
  pools: Map<CurrencyCode, EquityMarketPool>,
  deferReporting = false
) {
  const groups: { currencies: Set<CurrencyCode>; indices: number[] }[] = [];
  for (const [index, request] of requests.entries()) {
    const currencies = new Set(
      request.plan.flatMap(({ corporationId }) => {
        const corp = request.corps.get(String(corporationId));
        return corp ? [equityPoolCurrency(corp)] : [];
      })
    );
    const matches = groups.filter((group) =>
      [...currencies].some((currency) => group.currencies.has(currency))
    );
    for (const group of matches) {
      group.currencies.forEach((currency) => currencies.add(currency));
      groups.splice(groups.indexOf(group), 1);
    }
    groups.push({ currencies, indices: [index, ...matches.flatMap(({ indices }) => indices)] });
  }
  const raised = new Map<string, SellHoldingsForRedemptionResult>();
  const refused = new Set<string>();
  const errors = new Map<string, unknown>();
  await runInLanes(groups, 8, async ({ indices, currencies }) => {
    const wave = indices.sort((a, b) => a - b).map((index) => requests[index]!);
    const poolSlice = new Map([...pools].filter(([currency]) => currencies.has(currency)));
    try {
      const settled = await sellQueuedEquityWave(db, wave, poolSlice, deferReporting);
      if (settled) {
        for (const [id, sale] of settled) raised.set(id, sale);
      } else {
        for (const { fund } of wave) refused.add(String(fund._id));
      }
    } catch (error) {
      for (const { fund } of wave) errors.set(String(fund._id), error);
    }
  });
  return { raised, refused, errors };
}

export async function sellQueuedEquityWave(
  db: Db,
  requests: readonly QueuedEquitySale[],
  pools: Map<CurrencyCode, EquityMarketPool>,
  deferReporting = false
): Promise<Map<string, SellHoldingsForRedemptionResult> | undefined> {
  const first = requests[0];
  if (!first) return new Map();
  if (boundSession(db) || typeof db.client?.startSession !== "function") return;
  const ids = new Map<string, ObjectId>();
  for (const { plan } of requests) {
    if (new Set(plan.map(({ corporationId }) => String(corporationId))).size !== plan.length)
      return;
    for (const { corporationId } of plan) ids.set(String(corporationId), corporationId);
  }
  const now = new Date();
  const runningPools = new Map([...pools].map(([currency, pool]) => [currency, { ...pool }]));
  const poolSales = new Map<CurrencyCode, number>();
  const noPendingSettlement = {
    pendingMoneyMoveReceipt: { $exists: false },
    pendingSettlementProjection: { $exists: false },
  };
  try {
    const result = await withSessionDb(db, async (tx) => {
      // Transaction retries need the same opening quotes.
      for (const [currency, pool] of pools) runningPools.set(currency, { ...pool });
      poolSales.clear();
      const custodies = await corporationsCollection(tx)
        .find(
          { _id: { $in: [...ids.values()] } },
          {
            projection: {
              shareholders: 1,
              publicFloat: 1,
              orderFlowWindowSellValue: 1,
              countryId: 1,
              liquidCurrencyCode: 1,
              totalShares: 1,
            },
          }
        )
        .toArray();
      const custodyById = new Map(custodies.map((row) => [String(row._id), row]));
      const updates: AnyBulkWriteOperation<Corporation>[] = [];
      const receipts: IndexFundTransaction[] = [];
      const trades: ShareTradeHistory[] = [];
      const entries: TxInput[] = [];
      const results = new Map<string, SellHoldingsForRedemptionResult>();
      const fundOps: AnyBulkWriteOperation<SettlementFund>[] = [];
      for (const { fund, plan, corps, input } of requests) {
        const firstUpdate = updates.length;
        let cashRaisedAnchor = 0;
        let cashAfter = fund.cashAnchor;
        let sharesSold = 0;
        let holdings = fund.holdings;
        for (const sale of plan) {
          if (cashRaisedAnchor >= input.cashNeededAnchor) break;
          const id = String(sale.corporationId);
          const corp = corps.get(id);
          const current = custodyById.get(id);
          if (!corp || !current) throw new EquitySaleGuardMiss();
          const currency = equityPoolCurrency(corp);
          const pool = runningPools.get(currency);
          // Issuer-funded legs and escrow buybacks keep their recoverable settlement path.
          if (!pool) throw new EquitySaleGuardMiss();
          const quote = await loadEquityQuote(
            tx,
            { ...corp, publicFloat: current.publicFloat },
            { pools: runningPools }
          );
          const shares = sale.sharesToSell;
          if (quote.active && shares > quote.bidDepthShares) continue;
          const price = quote.bidPriceLocal;
          const native = shares * price;
          const proceeds =
            Math.round(
              shareTradeAnchorValue(
                shares,
                { ...corp, sharePrice: price },
                fxRateForCorpFromMap(corp, input.fxByCurrency)
              ) * 100
            ) / 100;
          if (
            !Number.isFinite(proceeds) ||
            proceeds <= 0 ||
            !Number.isFinite(native) ||
            native <= 0
          )
            continue;
          const shareholders = current.shareholders ?? [];
          const fundHolders = shareholders.filter(({ fundId }) => fundId?.equals(fund._id));
          if (fundHolders.length > 1) throw new EquitySaleGuardMiss();
          const own = fundHolders[0];
          const custody = quoteFloatCustody({
            direction: "sell",
            fundShares: own?.shares ?? 0,
            publicFloat: current.publicFloat ?? 0,
            shares,
            price,
            average: own?.avgCostPerShare,
          });
          if (
            !custody ||
            !Number.isSafeInteger(custody.publicFloat) ||
            custody.publicFloat > current.totalShares ||
            (custody.average !== undefined && !Number.isFinite(custody.average)) ||
            (holdings.find(({ corporationId }) => corporationId.equals(sale.corporationId))
              ?.shares ?? 0) < shares
          )
            throw new EquitySaleGuardMiss();
          if (!cashDeltaIsRepresented(cashAfter, proceeds)) throw new EquitySaleGuardMiss();
          const legs = splitEquityPoolCashLeg(
            {
              kind: "debit",
              amount: native,
              collection: "equityMarketPools",
              filter: { _id: currency },
              path: "cashLocal",
              note: "Redemption sale funded by the equity pool",
            },
            pool
          );
          let cash = pool.cashLocal;
          let remainder = pool.cashRemainderLocal ?? 0;
          for (const leg of legs) {
            const delta = leg.kind === "debit" ? -leg.amount : leg.amount;
            const opening = leg.path === "cashLocal" ? cash : remainder;
            if (!cashDeltaIsRepresented(opening, delta) || opening + delta < 0)
              throw new EquitySaleGuardMiss();
            if (leg.path === "cashLocal") cash += delta;
            else remainder += delta;
          }
          pool.cashLocal = cash;
          if (pool.cashRemainderLocal !== undefined || remainder !== 0)
            pool.cashRemainderLocal = remainder;
          poolSales.set(currency, (poolSales.get(currency) ?? 0) + native);
          const saleFlow = isOrderFlowPriceEligible(current.publicFloat ?? 0, corp.totalShares);
          const after = shareholders.flatMap((holder) =>
            holder !== own
              ? [holder]
              : custody.fundShares > 0
                ? [
                    {
                      ...holder,
                      shares: custody.fundShares,
                      ...(fund.mandate?.mode === "picked_stocks"
                        ? { passiveIndexEligible: false }
                        : {}),
                    },
                  ]
                : []
          );
          updates.push({
            updateOne: {
              filter: {
                _id: corp._id,
                ...noPendingSettlement,
                countryId: corp.countryId ?? null,
                liquidCurrencyCode: corp.liquidCurrencyCode ?? { $exists: false },
                shareholders: current.shareholders ?? { $exists: false },
                publicFloat: current.publicFloat ?? { $exists: false },
                ...(saleFlow
                  ? {
                      orderFlowWindowSellValue: current.orderFlowWindowSellValue ?? {
                        $exists: false,
                      },
                    }
                  : {}),
              },
              update: {
                $inc: {
                  publicFloat: shares,
                  ...(saleFlow ? { orderFlowWindowSellValue: native } : {}),
                },
                $set: { shareholders: after },
              },
            },
          });
          current.shareholders = after;
          current.publicFloat = (current.publicFloat ?? 0) + shares;
          if (saleFlow)
            current.orderFlowWindowSellValue = (current.orderFlowWindowSellValue ?? 0) + native;
          const settlementKey = `fund-float:${fund._id}:${randomUUID()}`;
          entries.push(
            {
              type: "stock_trade_sell",
              turn: input.turn,
              createdAt: now,
              subjectType: "fund",
              subjectId: fund._id,
              subjectName: fund.name,
              amount: proceeds,
              anchorAmount: proceeds,
              currencyCode: fund.anchorCurrencyCode,
              counterpartyType: "system",
              counterpartyName: "Public float",
              meta: {
                corporationId: id,
                shares,
                pricePerShareAnchor: sale.pricePerShareAnchor,
                source: input.note,
                settlementKey,
              },
            },
            {
              type: "stock_trade_buy",
              turn: input.turn,
              createdAt: now,
              subjectType: "system",
              subjectName: `Equity pool ${currency}`,
              amount: -native,
              anchorAmount: -proceeds,
              currencyCode: currency,
              counterpartyType: "system",
              counterpartyName: "Public float",
              meta: { source: "fund-float-counterparty", settlementKey, cashPath: "cashLocal" },
            }
          );
          receipts.push({
            _id: new ObjectId(),
            fundId: fund._id,
            kind: "public_float_sell",
            corporationId: corp._id,
            shares,
            navAnchor: sale.pricePerShareAnchor,
            amountAnchor: proceeds,
            note: input.note,
            createdAt: now,
          });
          trades.push({
            _id: new ObjectId(),
            corporationId: corp._id,
            kind: "market_sell",
            turn: input.turn,
            createdAt: now,
            shares,
            pricePerShareAnchor: proceeds / shares,
            totalAnchor: proceeds,
            from: { name: `${fund.name} (index fund)` },
            to: null,
            corpCurrencyCode: currency,
            note: input.note,
          });
          holdings = updateHoldingAfterSale(holdings, corp._id, shares, sale.pricePerShareAnchor);
          cashRaisedAnchor += proceeds;
          cashAfter += proceeds;
          sharesSold += shares;
        }
        const salesExecuted = updates.length - firstUpdate;
        results.set(String(fund._id), { cashRaisedAnchor, sharesSold, salesExecuted });
        if (!salesExecuted) continue;
        fundOps.push({
          updateOne: {
            filter: {
              _id: fund._id,
              ...noPendingSettlement,
              cashAnchor: fund.cashAnchor,
              holdings: fund.holdings,
              floatSettlementGeneration: fund.floatSettlementGeneration ?? { $exists: false },
              $or: [
                { floatSettlementPlan: { $exists: false } },
                { "floatSettlementPlan.state": { $in: ["completed", "cancelled"] } },
              ],
            },
            update: {
              $set: { cashAnchor: cashAfter, holdings },
              $inc: { floatSettlementGeneration: salesExecuted },
            },
          },
        });
      }
      if (!updates.length) return results;
      const poolOps: AnyBulkWriteOperation<EquityMarketPool>[] = [...poolSales].map(
        ([currency, amount]) => {
          const opening = pools.get(currency)!;
          const closing = runningPools.get(currency)!;
          return {
            updateOne: {
              filter: {
                _id: currency,
                ...noPendingSettlement,
                cashLocal: opening.cashLocal,
                cashRemainderLocal: opening.cashRemainderLocal ?? { $exists: false },
              },
              update: {
                $set: {
                  cashLocal: closing.cashLocal,
                  updatedAt: now,
                  ...(closing.cashRemainderLocal !== undefined
                    ? { cashRemainderLocal: closing.cashRemainderLocal }
                    : {}),
                },
                $inc: { "lifetime.salesOut": amount },
              },
            },
          };
        }
      );
      const debited = await equityMarketPoolsCollection<EquityMarketPool>(tx).bulkWrite(poolOps);
      if (debited.matchedCount !== poolOps.length) throw new EquitySaleGuardMiss();
      const credited = await corporationsCollection(tx).bulkWrite(updates);
      if (credited.matchedCount !== updates.length) throw new EquitySaleGuardMiss();
      const fundUpdate = await indexFundsCollection<SettlementFund>(tx).bulkWrite(fundOps);
      if (fundUpdate.matchedCount !== fundOps.length) throw new EquitySaleGuardMiss();
      await indexFundTransactionsCollection(tx).insertMany(receipts);
      await shareTradeHistoryCollection(tx).insertMany(trades);
      if (deferReporting && first.input.turn !== undefined) {
        await stageTurnFinancialLog(tx, {
          source: "fund",
          turn: first.input.turn,
          entries,
          thresholds: first.input.audit.thresholds,
          turnLengthMinutes: first.input.audit.turnLength,
          ...(first.input.fxByCurrency ? { rates: [...first.input.fxByCurrency] } : {}),
        });
      } else {
        await emitTxBulk(tx, entries, first.input.audit.thresholds, {
          turnLengthMinutes: first.input.audit.turnLength,
          ratesByCurrency: first.input.fxByCurrency,
        });
      }
      return results;
    });
    for (const currency of poolSales.keys()) {
      const pool = pools.get(currency)!;
      const closing = runningPools.get(currency)!;
      pool.cashLocal = closing.cashLocal;
      pool.cashRemainderLocal = closing.cashRemainderLocal;
    }
    return result;
  } catch (error) {
    if (
      error instanceof EquitySaleGuardMiss ||
      (error &&
        typeof error === "object" &&
        "code" in error &&
        [20, 263, 303].includes(Number(error.code)))
    )
      return;
    throw error;
  }
}

// ── Shared per-sale execution helper ─────────────────────────────────────────

type OneHoldingSaleOptions = {
  audit?: FloatAuditContext;
  expectedGeneration?: number;
  session?: ClientSession;
  note?: string;
  settlementCounterparty?: "market" | "issuer";
  /** Preloaded FX inputs shared across the sale pass. */
  fxByCurrency?: ReadonlyMap<CurrencyCode, number>;
  /**
   * The sale's equity pool, read once by the caller. Prices the quote and
   * answers pool existence for the settle and commit legs, which would
   * otherwise each read the same document again.
   */
  pools?: Map<CurrencyCode, EquityMarketPool>;
  pricing?: { quote: Awaited<ReturnType<typeof loadEquityQuote>>; cashLocal?: number };
};

type OneHoldingSaleResult = {
  proceedsAnchor: number;
  updatedHoldings: IndexFundHolding[];
  settlementGeneration: number;
  undo?: () => Promise<void>;
};

/**
 * Execute a single holding-sale leg: settle issuer debit, debit shares from
 * fund, credit cash, update holdings, insert tx + trade history.
 * Returns null if the sale could not be executed (issuer block, insufficient
 * holdings, etc.). The caller skips a proven refusal and resumes an unknown outcome.
 */
async function executeOneHoldingSale(
  db: Db,
  fund: SettlementFund,
  corp: CorpQuoteRow,
  sale: { corporationId: ObjectId; sharesToSell: number; pricePerShareAnchor: number },
  turn: number,
  options?: OneHoldingSaleOptions
): Promise<OneHoldingSaleResult | { settlementGeneration: number } | null> {
  const settlementDb = fundSettlementDb(db, options?.session);
  const pools = options?.pools ?? (await loadEquityPoolsByCurrency(settlementDb));
  const pricing = options?.pricing;
  const quote =
    pricing && pricing.cashLocal === pools.get(equityPoolCurrency(corp))?.cashLocal
      ? pricing.quote
      : await loadEquityQuote(settlementDb, corp, { pools });
  const issuerFunded = options?.settlementCounterparty === "issuer";
  if (!issuerFunded && quote.active && sale.sharesToSell > quote.bidDepthShares) return null;
  const executionPrice = issuerFunded ? resolveShareExecutionPrice(corp) : quote.bidPriceLocal;
  const fxByCurrency = options?.fxByCurrency ?? (await loadFxRatesByCurrency(settlementDb));
  const fxRate = fxRateForCorpFromMap(corp, fxByCurrency);
  const proceedsAnchor =
    Math.round(
      shareTradeAnchorValue(sale.sharesToSell, { ...corp, sharePrice: executionPrice }, fxRate) *
        100
    ) / 100;
  const audit = options?.audit ?? (await loadFloatAuditContext(settlementDb, options?.session));
  const prepared = await prepareFundFloatTrade(settlementDb, {
    fund,
    corp,
    direction: "sell",
    shares: sale.sharesToSell,
    priceLocal: executionPrice,
    priceAnchor: sale.pricePerShareAnchor,
    amountAnchor: proceedsAnchor,
    turn,
    pools,
    issuerFunded,
    audit,
    expectedGeneration: options?.expectedGeneration,
    note: options?.note ?? "Redemption liquidity",
    holdingsAfter: (holdings) =>
      updateHoldingAfterSale(
        holdings,
        sale.corporationId,
        sale.sharesToSell,
        sale.pricePerShareAnchor
      ),
  });
  if (!prepared || !(await claimFundFloatPlan(settlementDb, prepared.fund, prepared.plan)))
    return null;
  const settlementGeneration = (prepared.fund.floatSettlementGeneration ?? 0) + 1;
  if (!(await settleFundFloatPlan(settlementDb, fund._id, prepared.plan)))
    return { settlementGeneration };
  applyFundFloatPoolCash(pools, prepared.plan);
  return {
    proceedsAnchor,
    updatedHoldings: prepared.plan.holdingsAfter,
    settlementGeneration,
    ...(options?.session
      ? {}
      : {
          undo: async () => {
            await reverseCompletedFundFloatPlan(db, fund._id, prepared.plan);
          },
        }),
  };
}

// ── sellFundHoldingShares ─────────────────────────────────────────────────────

/**
 * Sell exactly `min(maxShares, held)` shares of ONE corporation back to the
 * public float. The share cap applies before the same settlement used by
 * `sellFundHoldingsForRedemptionCash`.
 */
export async function sellFundHoldingShares(
  db: Db,
  fund: SettlementFund,
  corporationId: ObjectId,
  maxShares: number,
  options?: {
    session?: ClientSession;
    note?: string;
    settlementCounterparty?: "market" | "issuer";
    thresholds?: TxThresholds;
    fxByCurrency?: ReadonlyMap<CurrencyCode, number>;
    turn?: number;
    audit?: FloatAuditContext;
    pools?: Map<CurrencyCode, EquityMarketPool>;
  }
): Promise<SellHoldingsForRedemptionResult> {
  const holding = fund.holdings.find(
    (h) => h.corporationId.toString() === corporationId.toString()
  );
  if (!holding || holding.shares <= 0) {
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }

  const settlementDb = fundSettlementDb(db, options?.session);
  const corps = (await corporationsCollection<CorpQuoteRow>(settlementDb)
    .find({ _id: corporationId })
    .project({
      _id: 1,
      name: 1,
      sharePrice: 1,
      fundamentalSharePrice: 1,
      publicFloat: 1,
      totalShares: 1,
      liquidCurrencyCode: 1,
      countryId: 1,
      shareBuybackMode: 1,
    })
    .toArray()) as CorpQuoteRow[];

  const corp = corps[0];
  if (!corp) {
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }

  // One read of the sale's pool serves both quotes and both pool-existence
  // checks below; nothing writes the pool before the sale's own debit.
  const currency = equityPoolCurrency(corp);
  const pools = options?.pools ?? new Map<CurrencyCode, EquityMarketPool>();
  if (!options?.pools) {
    const pool = await readEquityPool(settlementDb, currency);
    if (pool) pools.set(currency, pool);
  }
  const cashLocal = pools.get(currency)?.cashLocal;
  const quote = await loadEquityQuote(settlementDb, corp, { pools });
  const issuerFunded = options?.settlementCounterparty === "issuer";
  const sharesToSell = Math.min(
    maxShares,
    Math.floor(holding.shares),
    issuerFunded || !quote.active ? Number.MAX_SAFE_INTEGER : quote.bidDepthShares
  );
  if (sharesToSell <= 0) {
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }

  const executionPrice = issuerFunded ? resolveShareExecutionPrice(corp) : quote.bidPriceLocal;
  if (!Number.isFinite(executionPrice) || executionPrice <= 0) {
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }

  const fxByCurrency = options?.fxByCurrency ?? (await loadFxRatesByCurrency(settlementDb));
  const fxRate = fxRateForCorpFromMap(corp, fxByCurrency);
  const pricePerShareAnchor = shareTradeAnchorValue(
    1,
    { ...corp, sharePrice: executionPrice },
    fxRate
  );
  if (pricePerShareAnchor <= 0) {
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }

  const turn = options?.turn ?? (await getCurrentTurn(settlementDb));

  const saleResult = await executeOneHoldingSale(
    db,
    fund,
    corp,
    { corporationId, sharesToSell, pricePerShareAnchor },
    turn,
    {
      ...options,
      audit:
        options?.audit ??
        (await loadFloatAuditContext(settlementDb, options?.session, options?.thresholds)),
      fxByCurrency,
      pools,
      pricing: { quote, cashLocal },
    }
  );

  if (!saleResult || !("proceedsAnchor" in saleResult)) {
    return { cashRaisedAnchor: 0, sharesSold: 0, salesExecuted: 0 };
  }

  return {
    cashRaisedAnchor: saleResult.proceedsAnchor,
    sharesSold: sharesToSell,
    salesExecuted: 1,
    ...(saleResult.undo ? { undo: saleResult.undo } : {}),
  };
}
