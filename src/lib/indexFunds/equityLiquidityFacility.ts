import { ObjectId, type Db } from "mongodb";
import type { Corporation, ShareOrder } from "@/lib/db/types/corporation";
import type { IndexFund, IndexFundTransaction } from "@/lib/db/types/indexFund";
import { insertFundTransactionsBulk, listFundsByIds } from "@/lib/indexFunds/fundQueries";
import { computeHoldingsValueAnchor } from "@/lib/indexFunds/fundAllocation";
import { loadOpenOrdersEscrowByFundId } from "@/lib/indexFunds/fundValuation";
import {
  cancelFundShareOrder,
  cancelFacilityQuoteChunk,
  placeFacilityQuoteChunk,
  placeFundQuotesBatch,
  type FundQuotePlacement,
  type PlaceFundShareBuyOrderResult,
  placeFundShareBuyOrder,
  placeFundShareSellOrder,
} from "@/lib/indexFunds/fundShareOrders";
import {
  planEquityLiquidityQuoteRules,
  equityLiquidityBidHeadroom,
  type EquityLiquidityRuleQuotePlan,
} from "@/lib/indexFunds/equityLiquidity/rules";
import { boundedParallelMap } from "@/lib/indexFunds/boundedParallelMap";
import { emitTx, emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { equityLiquidityFacilitySnapshotsCollection } from "@/lib/db/repositories/equityLiquidityFacilitySnapshots";

// A quote refresh touches few funds, so one chunk can fence their distinct
// balances and orders together without paying for another transaction.
export const EQUITY_LIQUIDITY_FUND_CONCURRENCY = 32;
const FACILITY_CHUNK_CONCURRENCY = 4;

function fundChunks<T>(groups: T[]): T[][] {
  const chunks: T[][] = [];
  for (let offset = 0; offset < groups.length; offset += EQUITY_LIQUIDITY_FUND_CONCURRENCY) {
    chunks.push(groups.slice(offset, offset + EQUITY_LIQUIDITY_FUND_CONCURRENCY));
  }
  return chunks;
}

export {
  EQUITY_LIQUIDITY_HALF_SPREAD,
  EQUITY_LIQUIDITY_MAX_LISTING_SHARE,
  EQUITY_LIQUIDITY_MAX_LISTINGS,
  EQUITY_LIQUIDITY_MAX_QUOTES_PER_FUND,
  EQUITY_LIQUIDITY_MAX_HOLDING_SHARE,
  EQUITY_LIQUIDITY_MAX_ISSUED_SHARE,
  EQUITY_LIQUIDITY_MAX_CASH_SHARE,
  EQUITY_LIQUIDITY_STRESS_HAIRCUT,
  EQUITY_LIQUIDITY_MAX_STRESS_LOSS_SHARE,
  EQUITY_LIQUIDITY_MIN_NOTIONAL_ANCHOR,
  EQUITY_LIQUIDITY_TARGET_NOTIONAL_ANCHOR,
  EQUITY_LIQUIDITY_TARGET_MARKET_CAP_SHARE,
} from "@/lib/indexFunds/equityLiquidity/rules";

export const EQUITY_LIQUIDITY_SNAPSHOTS_COLLECTION = "equityLiquidityFacilitySnapshots";

export interface EquityLiquidityListing {
  corporationId: ObjectId;
  referencePriceLocal: number;
  referencePriceAnchor: number;
  totalShares: number;
  fxRate: number;
  type?: Corporation["type"];
  secondaryType?: Corporation["secondaryType"];
  corporation: Pick<Corporation, "_id" | "countryId" | "liquidCurrencyCode">;
}

export interface EquityLiquidityQuotePlan {
  fundId: ObjectId;
  corporationId: ObjectId;
  bidShares: number;
  askShares: number;
  bidPriceLocal: number;
  askPriceLocal: number;
  referencePriceLocal: number;
  referencePriceAnchor: number;
  bidNotionalAnchor: number;
  stressLossAnchor: number;
}

export interface EquityLiquidityFacilitySnapshot {
  _id: ObjectId;
  turn: number;
  enabled: boolean;
  generatedAt: Date;
  priorQuotesCancelled: number;
  listingsEligible: number;
  quotePairsPlanned: number;
  quotePairsPlaced: number;
  quotePairsFailed: number;
  bidQuotesPlanned: number;
  bidQuotesPlaced: number;
  askQuotesPlanned: number;
  askQuotesPlaced: number;
  bidDepthAnchor: number;
  askDepthAnchor: number;
  stressLossAtRiskAnchor: number;
  participatingFunds: number;
}

/**
 * Allocate one provider to each quoted listing. Cash-at-risk is capped by both
 * 15 percent of live cash and a 0.5 percent AUM loss under a 10 percent price
 * shock. Bids may establish bounded inventory inside a fund's mandate; asks
 * remain capped by inventory. No synthetic cash or short inventory is used.
 */
export function planEquityLiquidityQuotes(input: {
  funds: IndexFund[];
  listings: EquityLiquidityListing[];
  totalListings: number;
  turn: number;
  bidHeadroomByFundId?: Map<string, number>;
}): EquityLiquidityQuotePlan[] {
  const plans: EquityLiquidityRuleQuotePlan[] = planEquityLiquidityQuoteRules({
    turn: input.turn,
    totalListings: input.totalListings,
    bidHeadroomByFundId: input.bidHeadroomByFundId,
    // Bond funds hold no equities and never quote on the equity book.
    funds: input.funds
      .filter((fund) => fund.kind !== "bond" && fund.mandate?.mode !== "picked_stocks")
      .map((fund) => ({
        id: fund._id.toString(),
        scope: fund.scope,
        kind: fund.kind as "broad" | "sector",
        countryId: fund.countryId,
        sectorType: fund.sectorType,
        cashAnchor: fund.cashAnchor,
        quotedNav: fund.quotedNav,
        unitSupply: fund.unitSupply,
        holdingValueAnchor: computeHoldingsValueAnchor(fund),
        holdings: fund.holdings.map((holding) => ({
          corporationId: holding.corporationId.toString(),
          shares: holding.shares,
        })),
        targetCorporationIds: fund.targetConstituents.map((target) =>
          target.corporationId.toString()
        ),
      })),
    listings: input.listings.map((listing) => ({
      corporationId: listing.corporationId.toString(),
      countryId: listing.corporation.countryId,
      type: listing.type,
      secondaryType: listing.secondaryType ?? undefined,
      referencePriceLocal: listing.referencePriceLocal,
      referencePriceAnchor: listing.referencePriceAnchor,
      totalShares: listing.totalShares,
    })),
  });
  return plans.map((plan) => ({
    ...plan,
    fundId: new ObjectId(plan.fundId),
    corporationId: new ObjectId(plan.corporationId),
  }));
}

export async function refreshEquityLiquidityFacility(input: {
  db: Db;
  turn: number;
  enabled: boolean;
  funds: IndexFund[];
  listings: EquityLiquidityListing[];
  totalListings: number;
  /** Present on the cron path so quote bids cannot consume the bond/cash reserve. */
  bondValueByFundId?: Map<string, number>;
  thresholds?: TxThresholds;
  turnLengthMinutes?: number;
  ratesByCurrency?: ReadonlyMap<string, number>;
}): Promise<EquityLiquidityFacilitySnapshot> {
  const { db, turn } = input;
  const priorQuotes = await shareOrdersCollection(db)
    .find(
      { liquidityProvider: true, status: "open" },
      {
        projection: {
          placerFundId: 1,
          corporationId: 1,
          type: 1,
          shares: 1,
          sharesRemaining: 1,
          pricePerShare: 1,
          escrowAnchor: 1,
        },
      }
    )
    .toArray();
  const priorBidEscrow = new Map<string, number>();
  for (const quote of priorQuotes) {
    if (quote.type !== "buy" || !quote.placerFundId) continue;
    const key = String(quote.placerFundId);
    priorBidEscrow.set(key, (priorBidEscrow.get(key) ?? 0) + (quote.escrowAnchor ?? 0));
  }
  const indicativeFunds = input.funds.map((fund) => ({
    ...fund,
    cashAnchor: fund.cashAnchor + (priorBidEscrow.get(String(fund._id)) ?? 0),
  }));
  const priorEscrow =
    input.enabled && input.bondValueByFundId
      ? await loadOpenOrdersEscrowByFundId(
          db,
          input.funds.map((fund) => fund._id)
        )
      : undefined;
  const indicativeHeadroom = priorEscrow
    ? new Map(
        indicativeFunds.map((fund) => {
          const id = String(fund._id);
          return [
            id,
            equityLiquidityBidHeadroom({
              cashAnchor: fund.cashAnchor,
              bondValueAnchor: input.bondValueByFundId?.get(id) ?? 0,
              holdingValueAnchor: computeHoldingsValueAnchor(fund),
              openBidEscrowAnchor: Math.max(
                0,
                (priorEscrow.get(id) ?? 0) - (priorBidEscrow.get(id) ?? 0)
              ),
            }),
          ] as const;
        })
      )
    : undefined;
  const targetPlans = input.enabled
    ? planEquityLiquidityQuotes({
        ...input,
        funds: indicativeFunds,
        bidHeadroomByFundId: indicativeHeadroom,
      })
    : [];
  const priorByKey = new Map<string, ShareOrder[]>();
  for (const quote of priorQuotes) {
    const key = `${quote.placerFundId}:${quote.corporationId}:${quote.type}`;
    const group = priorByKey.get(key) ?? [];
    group.push(quote);
    priorByKey.set(key, group);
  }
  const retainedQuoteIds = new Set<string>();
  const retainedBids = new Map<string, ShareOrder>();
  const retainedAsks = new Map<string, ShareOrder>();
  const matchingQuote = (plan: EquityLiquidityQuotePlan, side: "buy" | "sell") => {
    const shares = side === "buy" ? plan.bidShares : plan.askShares;
    const price = side === "buy" ? plan.bidPriceLocal : plan.askPriceLocal;
    const key = `${plan.fundId}:${plan.corporationId}:${side}`;
    return priorByKey
      .get(key)
      ?.find(
        (quote) =>
          quote.shares === shares &&
          quote.sharesRemaining === shares &&
          typeof quote.pricePerShare === "number" &&
          Math.abs(quote.pricePerShare - price) / price < 0.015
      );
  };
  for (const plan of targetPlans) {
    const key = `${plan.fundId}:${plan.corporationId}`;
    const bid = matchingQuote(plan, "buy");
    const ask = plan.askShares > 0 ? matchingQuote(plan, "sell") : undefined;
    if (bid) {
      retainedQuoteIds.add(String(bid._id));
      retainedBids.set(key, bid);
    }
    if (ask) {
      retainedQuoteIds.add(String(ask._id));
      retainedAsks.set(key, ask);
    }
  }
  const quotesToCancel = priorQuotes.filter((quote) => !retainedQuoteIds.has(String(quote._id)));
  const fundById = new Map(input.funds.map((fund) => [fund._id.toString(), fund]));
  let thresholds = input.thresholds;
  let turnLengthMinutes = input.turnLengthMinutes;
  const missingFundIds = new Map(
    priorQuotes.flatMap(({ placerFundId }) =>
      placerFundId && !fundById.has(String(placerFundId))
        ? [[String(placerFundId), placerFundId] as const]
        : []
    )
  );
  const cancellationFunds = new Map(fundById);
  if (priorQuotes.length > 0 || input.enabled) {
    const [txThresholds, cadence, otherFunds] = await Promise.all([
      thresholds ?? loadTxThresholds(db).catch(() => undefined),
      turnLengthMinutes ?? loadTurnLengthMinutes(db).catch(() => undefined),
      missingFundIds.size
        ? indexFundsCollection(db)
            .find(
              { _id: { $in: [...missingFundIds.values()] } },
              { projection: { name: 1, anchorCurrencyCode: 1 } }
            )
            .toArray()
        : [],
    ]);
    thresholds = txThresholds;
    turnLengthMinutes = cadence;
    for (const fund of otherFunds) cancellationFunds.set(String(fund._id), fund);
  }
  const quoteAudit = {
    thresholds,
    turnLengthMinutes,
    ratesByCurrency: input.ratesByCurrency ?? new Map<string, number>(),
  };
  const flushLedgerEntries = async (entries: TxInput[]): Promise<void> => {
    if (entries.length === 0) return;
    if (thresholds) await emitTxBulk(db, entries, thresholds, quoteAudit);
    else for (const entry of entries) await emitTx(db, entry);
  };
  const cancellationsByFund = new Map<string, ShareOrder[]>();
  for (const order of quotesToCancel) {
    // Preserve order within a fund because every cancellation refunds that
    // fund's escrow. Different funds do not share cash or inventory.
    const key = order.placerFundId?.toString() ?? "unknown";
    const group = cancellationsByFund.get(key) ?? [];
    group.push(order);
    cancellationsByFund.set(key, group);
  }
  await boundedParallelMap(
    fundChunks([...cancellationsByFund.values()]),
    FACILITY_CHUNK_CONCURRENCY,
    async (groups) => {
      const known = groups.flatMap((orders) => {
        const fund = cancellationFunds.get(String(orders[0].placerFundId));
        return fund ? [{ fund, orderIds: orders.map((order) => order._id) }] : [];
      });
      const batched =
        !known.length || (await cancelFacilityQuoteChunk(db, known, turn, quoteAudit));
      const ledgerEntries: TxInput[] = [];
      try {
        await boundedParallelMap(groups, EQUITY_LIQUIDITY_FUND_CONCURRENCY, async (orders) => {
          const fund = cancellationFunds.get(String(orders[0].placerFundId));
          if (batched && fund) return;
          for (const order of orders) {
            await cancelFundShareOrder(db, order._id, turn, {
              thresholds,
              turnLengthMinutes,
              fund,
              ledgerSink: ledgerEntries,
            });
          }
        });
      } finally {
        await flushLedgerEntries(ledgerEntries);
      }
    }
  );

  const snapshot: EquityLiquidityFacilitySnapshot = {
    _id: new ObjectId(),
    turn,
    enabled: input.enabled,
    generatedAt: new Date(),
    priorQuotesCancelled: quotesToCancel.length,
    listingsEligible: input.listings.length,
    quotePairsPlanned: 0,
    quotePairsPlaced: 0,
    quotePairsFailed: 0,
    bidQuotesPlanned: 0,
    bidQuotesPlaced: 0,
    askQuotesPlanned: 0,
    askQuotesPlaced: 0,
    bidDepthAnchor: 0,
    askDepthAnchor: 0,
    stressLossAtRiskAnchor: 0,
    participatingFunds: 0,
  };

  if (input.enabled) {
    if (input.bondValueByFundId && cancellationsByFund.size) {
      const ids = [...cancellationsByFund.keys()].flatMap((key) => {
        const fund = fundById.get(key);
        return fund ? [fund._id] : [];
      });
      const refreshed = await listFundsByIds(db, ids);
      for (const id of ids) fundById.delete(String(id));
      for (const fund of refreshed) fundById.set(String(fund._id), fund);
    }
    const plans = targetPlans;
    snapshot.bidQuotesPlanned = plans.length;
    snapshot.askQuotesPlanned = plans.filter((plan) => plan.askShares > 0).length;
    snapshot.quotePairsPlanned = snapshot.askQuotesPlanned;
    const listingById = new Map(
      input.listings.map((listing) => [listing.corporationId.toString(), listing])
    );
    const participatingFunds = new Set<string>();

    const plansByFund = new Map<string, EquityLiquidityQuotePlan[]>();
    const partialPlansByFund = new Map<string, EquityLiquidityQuotePlan[]>();
    for (const plan of plans) {
      const key = `${plan.fundId}:${plan.corporationId}`;
      const bid = retainedBids.get(key);
      const ask = retainedAsks.get(key);
      const listing = listingById.get(String(plan.corporationId));
      if (bid && (plan.askShares === 0 || ask)) {
        snapshot.bidQuotesPlaced++;
        snapshot.bidDepthAnchor += listing
          ? (plan.bidShares * bid.pricePerShare) / listing.fxRate
          : 0;
        if (ask) {
          snapshot.askQuotesPlaced++;
          snapshot.quotePairsPlaced++;
          snapshot.askDepthAnchor += listing
            ? (plan.askShares * ask.pricePerShare) / listing.fxRate
            : 0;
        }
        snapshot.stressLossAtRiskAnchor += plan.stressLossAnchor;
        participatingFunds.add(String(plan.fundId));
        continue;
      }
      const fundKey = String(plan.fundId);
      const groups = bid || ask ? partialPlansByFund : plansByFund;
      const group = groups.get(fundKey) ?? [];
      group.push(plan);
      groups.set(fundKey, group);
    }
    const buildPlacements = (
      fund: IndexFund,
      placeable: readonly EquityLiquidityQuotePlan[]
    ): FundQuotePlacement[] => {
      return placeable.map((plan) => {
        const listing = listingById.get(plan.corporationId.toString())!;
        const liquidityQuote = { turn, referencePrice: plan.referencePriceLocal };
        const key = `${plan.fundId}:${plan.corporationId}`;
        return {
          ...(retainedBids.has(key)
            ? {}
            : {
                bid: {
                  fund,
                  corp: listing.corporation,
                  shares: plan.bidShares,
                  limitPriceLocal: plan.bidPriceLocal,
                  fxRate: listing.fxRate,
                  turn,
                  liquidityQuote,
                  thresholds,
                  turnLengthMinutes,
                },
              }),
          ...(plan.askShares > 0 && !retainedAsks.has(key)
            ? {
                ask: {
                  corp: listing.corporation,
                  shares: plan.askShares,
                  limitPriceLocal: plan.askPriceLocal,
                  liquidityQuote,
                },
              }
            : {}),
        };
      });
    };

    type QuoteResult = { bid?: PlaceFundShareBuyOrderResult; ask?: PlaceFundShareBuyOrderResult };
    type PlacementOutcome = {
      quotePairsPlaced: number;
      quotePairsFailed: number;
      bidQuotesPlaced: number;
      askQuotesPlaced: number;
      bidDepthAnchor: number;
      askDepthAnchor: number;
      stressLossAtRiskAnchor: number;
      participatingFundId: string | null;
    };
    const tallyPlacements = (
      placeable: readonly EquityLiquidityQuotePlan[],
      results: readonly QuoteResult[],
      missing: number
    ): PlacementOutcome => {
      const outcome: PlacementOutcome = {
        quotePairsPlaced: 0,
        quotePairsFailed: missing,
        bidQuotesPlaced: 0,
        askQuotesPlaced: 0,
        bidDepthAnchor: 0,
        askDepthAnchor: 0,
        stressLossAtRiskAnchor: 0,
        participatingFundId: null,
      };
      results.forEach(({ bid, ask }, i) => {
        const plan = placeable[i];
        const listing = listingById.get(plan.corporationId.toString())!;
        const key = `${plan.fundId}:${plan.corporationId}`;
        const priorBid = retainedBids.get(key);
        const priorAsk = retainedAsks.get(key);
        if (!priorBid && !bid?.ok) {
          outcome.quotePairsFailed++;
          return;
        }
        outcome.bidQuotesPlaced++;
        outcome.bidDepthAnchor +=
          (plan.bidShares * (priorBid?.pricePerShare ?? plan.bidPriceLocal)) / listing.fxRate;
        if (plan.askShares > 0) {
          if (!priorAsk && !ask?.ok) {
            outcome.quotePairsFailed++;
          } else {
            outcome.quotePairsPlaced++;
            outcome.askQuotesPlaced++;
            outcome.askDepthAnchor +=
              (plan.askShares * (priorAsk?.pricePerShare ?? plan.askPriceLocal)) / listing.fxRate;
          }
        }
        outcome.stressLossAtRiskAnchor += plan.stressLossAnchor;
        outcome.participatingFundId = plan.fundId.toString();
      });
      return outcome;
    };

    const placeGroups = async (
      groups: EquityLiquidityQuotePlan[][],
      partial: boolean
    ): Promise<PlacementOutcome[]> => {
      if (groups.length === 0) return [];
      const ready = groups.map((group) => {
        const fund = fundById.get(String(group[0].fundId));
        const placeable = fund
          ? group.filter((plan) => listingById.has(String(plan.corporationId)))
          : [];
        return { group, fund, placeable, placements: fund ? buildPlacements(fund, placeable) : [] };
      });
      const settled = await boundedParallelMap(
        fundChunks(ready.filter(({ placements }) => placements.length)),
        FACILITY_CHUNK_CONCURRENCY,
        async (chunk) => {
          const rows = await placeFacilityQuoteChunk(
            db,
            chunk.map(({ fund, placements }) => ({ fundId: fund!._id, placements })),
            { ...quoteAudit, sequentialCashDebits: partial }
          );
          return rows?.map((row, i) => [chunk[i], row] as const) ?? [];
        }
      );
      const rowsByGroup = new Map(settled.flat());
      const passTransactions: Omit<IndexFundTransaction, "_id">[] = [];
      const passLedgerEntries: TxInput[] = [];
      try {
        const fallback = ready.filter(
          (group) => group.placements.length && !rowsByGroup.has(group)
        );
        await boundedParallelMap(fallback, EQUITY_LIQUIDITY_FUND_CONCURRENCY, async (group) => {
          const { fund, placements } = group;
          if (!partial) {
            const batch = await placeFundQuotesBatch(db, fund!, placements, new Map());
            if (batch) {
              passTransactions.push(...batch.escrowTxs);
              passLedgerEntries.push(...batch.ledgerEntries);
              rowsByGroup.set(group, batch.results);
              return;
            }
          }
          const rows: QuoteResult[] = [];
          for (const placement of placements) {
            const bid = placement.bid
              ? await placeFundShareBuyOrder(db, {
                  ...placement.bid,
                  txSink: passTransactions,
                  ledgerSink: passLedgerEntries,
                })
              : undefined;
            const ask =
              placement.ask && (!placement.bid || (bid?.ok && (partial || bid.orderId)))
                ? await placeFundShareSellOrder(db, {
                    ...placement.ask,
                    fund: fund!,
                    reservedOpenShares: 0,
                  })
                : undefined;
            rows.push({ bid: bid?.ok && !partial && !bid.orderId ? { ok: false } : bid, ask });
          }
          rowsByGroup.set(group, rows);
        });
      } finally {
        try {
          if (passTransactions.length) await insertFundTransactionsBulk(db, passTransactions);
        } finally {
          if (passLedgerEntries.length) await flushLedgerEntries(passLedgerEntries);
        }
      }
      return ready.flatMap((group) => {
        const { placeable } = group;
        const rows = rowsByGroup.get(group) ?? [];
        const missing = group.group.length - placeable.length;
        return partial
          ? [
              tallyPlacements([], [], missing),
              ...rows.map((row, i) => tallyPlacements([placeable[i]], [row], 0)),
            ]
          : [tallyPlacements(placeable, rows, missing)];
      });
    };

    const fullOutcomes = await placeGroups([...plansByFund.values()], false);
    const partialOutcomes = await placeGroups([...partialPlansByFund.values()], true);
    for (const outcome of [...partialOutcomes, ...fullOutcomes]) {
      snapshot.quotePairsPlaced += outcome.quotePairsPlaced;
      snapshot.quotePairsFailed += outcome.quotePairsFailed;
      snapshot.bidQuotesPlaced += outcome.bidQuotesPlaced;
      snapshot.askQuotesPlaced += outcome.askQuotesPlaced;
      snapshot.bidDepthAnchor += outcome.bidDepthAnchor;
      snapshot.askDepthAnchor += outcome.askDepthAnchor;
      snapshot.stressLossAtRiskAnchor += outcome.stressLossAtRiskAnchor;
      if (outcome.participatingFundId) participatingFunds.add(outcome.participatingFundId);
    }
    snapshot.participatingFunds = participatingFunds.size;
  }

  await equityLiquidityFacilitySnapshotsCollection<EquityLiquidityFacilitySnapshot>(db).replaceOne(
    { turn },
    snapshot,
    { upsert: true }
  );
  return snapshot;
}
