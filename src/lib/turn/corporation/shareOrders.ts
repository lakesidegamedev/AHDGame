import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { crossShareOrders } from "@/lib/corporations/rules/shareOrderbookCross";
import { isShareOrderExpired } from "@/lib/corporations/rules/shareOrderExpiry";
import type { AnyBulkWriteOperation } from "mongodb";
import type { ShareDelta, PendingHistoryEmit } from "@/lib/turn/corporation/shareOrderTypes";
import {
  loadStockWithholdingContexts,
  withholdStockReceipt,
} from "@/lib/budget/stockSaleWithholding";
import { ObjectId } from "mongodb";
import {
  holdingCostBasis,
  holdingShares,
  mergeHoldingTerms,
  positionHoldingTerms,
  anchorHoldingPosition,
  purchasedHoldingTerms,
  takeReservedHoldingShares,
  matureHoldingTerms,
  type ShareHoldingTerms,
} from "@/lib/corporations/rules/holdingTerms";
import {
  pendingStockTaxReceipt,
  stockSaleTaxReceipt,
} from "@/lib/corporations/rules/stockTaxReceipt";
import type { PendingStockTaxReceipt } from "@/lib/budget/rules/capitalGainsTax";
import type { Db } from "mongodb";
import type { IndexFund } from "@/lib/db/types";
import { emitTxBulk, loadTxThresholds } from "@/lib/financialTxLog/emit";
import { buildPersonalBalanceBulkOp } from "@/lib/currency/characterFunds";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  anchorToCorpCapital,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { recordShareTrades } from "@/lib/corporations/shareTradeHistory";
import type { ShareTradeParty } from "@/lib/db/types/shareTradeHistory";
import { loadEquityPoolsByCurrency, loadEquityQuote } from "@/lib/equities/marketPool";
import {
  poolSellCapLocal,
  poolSellRemainingLocal,
  recordPoolSellAbsorbed,
} from "@/lib/equities/blockPacing";
import {
  allocateEquityPoolSellBudgets,
  type EquityPoolSellDemand,
} from "@/lib/equities/equityPoolSellAllocation";
import type { EquityMarketPool } from "@/lib/db/types";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import type { Document } from "mongodb";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { equityMarketPoolsCollection } from "@/lib/db/repositories/equityMarketPools";

/**
 * Check all open share orders and fill any that match the current market price.
 * Buy orders fill when sharePrice <= pricePerShare (and public float has enough shares).
 * Sell orders fill when sharePrice >= pricePerShare (proceeds credited to seller).
 *
 * `turn` is stamped on every emitted `shareTradeHistory` row.
 */
export async function fillPendingShareOrders(
  db: Db,
  now: Date,
  turn: number,
  holdingTaxStartTurn?: number
): Promise<void> {
  await withTurnValueSettlement(db, "queued-share-order-fill", turn, (db) =>
    settlePendingShareOrders(db, now, turn, holdingTaxStartTurn)
  );
}

async function settlePendingShareOrders(
  db: Db,
  now: Date,
  turn: number,
  holdingTaxStartTurn?: number
): Promise<void> {
  const holdingTaxActive = holdingTaxStartTurn !== undefined && turn >= holdingTaxStartTurn;
  let personalForexEnabled = false;
  // Peer-fill orphan recovery deliberately does NOT run here: the receipt scan is a query-per-row N+1 that does not belong on the turn path. Lonely receipts are re-driven by the periodic `runShareFillRecoveryPass` driver (cron sweep in multiplayer, post-turn pass on the singleplayer advance route), and `prepareShareFillClaim` still covers any order that sees another fill.

  // Fill decisions and their escrow/history writes only use these order
  // fields; the query filter still applies `status` server-side.
  const openOrders = await shareOrdersCollection(db)
    .find(
      { status: "open", activeShareFillKey: { $exists: false } },
      {
        projection: {
          _id: 1,
          characterId: 1,
          corporationId: 1,
          escrowAmount: 1,
          escrowAnchor: 1,
          placerCorporationId: 1,
          placerFundId: 1,
          pricePerShare: 1,
          sharesDebitedAtCreation: 1,
          holdingTerms: 1,
          sharesRemaining: 1,
          type: 1,
          createdAt: 1,
        },
      }
    )
    .toArray();

  if (openOrders.length === 0) return;

  // Group orders by corporationId
  const ordersByCorp = new Map<string, typeof openOrders>();
  for (const order of openOrders) {
    const key = order.corporationId.toString();
    const list = ordersByCorp.get(key) ?? [];
    list.push(order);
    ordersByCorp.set(key, list);
  }

  const corpIds = [...ordersByCorp.keys()].map((k) => new ObjectId(k));
  // Keep the full shareholder array for live holding caps. Other corporation
  // payload fields are not read by this matcher.
  const [corpDocs, fxByCurrency, equityPools] = await Promise.all([
    corporationsCollection(db)
      .find(
        { _id: { $in: corpIds } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            liquidCurrencyCode: 1,
            fundamentalSharePrice: 1,
            publicFloat: 1,
            sharePrice: 1,
            totalShares: 1,
            liquidCapital: 1,
            shareholders: 1,
            poolSellAbsorbedTurn: 1,
            poolSellAbsorbedLocal: 1,
          },
        }
      )
      .toArray(),
    loadFxRatesByCurrency(db),
    loadEquityPoolsByCurrency(db),
  ]);
  const corpMap = new Map(corpDocs.map((c) => [c._id.toString(), c]));

  // Pre-load FX rates once so we can normalize each fill's local-currency
  // amount to ₳ before aggregating (Option B — order.pricePerShare and
  // order.escrowAmount are in each target corp's liquidCurrencyCode, and
  // adjustments here batch across corps of different currencies).

  // All maps below store ₳. Each contribution converts from target-corp-local
  // to ₳ at attribution time; payout converts ₳ → payee's home currency.
  const charCashAdjustments = new Map<string, number>();
  // liquidCapital adjustments for corporations that placed sell orders
  const corpCashAdjustments = new Map<string, number>(); // placerCorpId -> proceeds
  // shareholder updates per corporation (track incrementally), carrying fill price
  const corpShareholderUpdates = new Map<string, Map<string, ShareDelta>>();
  const corpFloatDeltas = new Map<string, number>(); // corpId -> publicFloat delta
  // Treasury-backed market maker: issuer liquidCapital delta from float fills.
  // Buy fills credit the issuer (the buyer's payment); sell fills debit it,
  // capped at the issuer's treasury, so a limit order can't mint money via the
  // float the way the market-sell cap already prevents.
  const corpTreasuryDeltas = new Map<string, number>(); // corpId -> liquidCapital delta (local)
  const poolCashRemaining = new Map<CurrencyCode, number>();
  const poolFlows = new Map<CurrencyCode, { purchasesIn: number; salesOut: number }>();
  // corpId -> local value the pool bought from sellers this turn (block pacing)
  const poolSellAbsorbed = new Map<string, number>();
  // ── Index-fund-owned buy orders ──────────────────────────────────────────
  // Fund share credits per corp (corp → fund → ShareDelta) applied after the
  // corp bulk writes via creditSharesToFund.
  const fundShareholderUpdates = new Map<string, Map<string, ShareDelta>>();
  // Unused-escrow refunds per fund (fundId → ₳ refund) credited back to cashAnchor.
  const fundCashAdjustments = new Map<string, number>();
  const historyEmits: PendingHistoryEmit[] = [];

  const orderFillOps: {
    updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> };
  }[] = [];
  for (const order of openOrders) {
    if (!order.holdingTerms || order.placerCorporationId || order.placerFundId) continue;
    const matured = matureHoldingTerms(order.holdingTerms, turn);
    if (matured.shortTermLots.length === order.holdingTerms.shortTermLots.length) continue;
    orderFillOps.push({
      updateOne: {
        filter: {
          _id: order._id,
          status: "open",
          activeShareFillKey: { $exists: false },
          sharesRemaining: order.sharesRemaining,
          holdingTerms: order.holdingTerms,
        },
        update: { $set: { holdingTerms: matured } },
      },
    });
    order.holdingTerms = matured;
  }

  // One pool document per currency; read them once for the whole loop.
  const marketQuotesByCorp = new Map<string, Awaited<ReturnType<typeof loadEquityQuote>>>();
  const sellDemands: EquityPoolSellDemand[] = [];

  // Allocate the opening pool cash before resolving any order. Without this
  // pass, the first corporation in Mongo's order is able to consume all of a
  // currency's cash and later corporations receive no bid at all.
  for (const [corpIdStr, orders] of ordersByCorp) {
    const corp = corpMap.get(corpIdStr);
    if (!corp) continue;

    const marketQuote = await loadEquityQuote(db, corp, { pools: equityPools });
    marketQuotesByCorp.set(corpIdStr, marketQuote);
    if (!marketQuote.active || !(marketQuote.bidPriceLocal > 0)) continue;

    const remainingCharacterShares = new Map<string, number>();
    let notionalLocal = 0;
    for (const order of orders) {
      if (
        order.type !== "sell" ||
        order.placerFundId ||
        marketQuote.bidPriceLocal < order.pricePerShare
      ) {
        continue;
      }

      let shares = Math.max(0, order.sharesRemaining);
      if (
        !order.placerCorporationId &&
        order.characterId &&
        order.sharesDebitedAtCreation !== true
      ) {
        const sellerId = order.characterId.toString();
        const knownShares = remainingCharacterShares.has(sellerId)
          ? remainingCharacterShares.get(sellerId)!
          : Math.max(
              0,
              (corp.shareholders ?? []).find(
                (shareholder) => shareholder.characterId?.toString() === sellerId
              )?.shares ?? 0
            );
        shares = Math.min(shares, knownShares);
        remainingCharacterShares.set(sellerId, Math.max(0, knownShares - shares));
      }
      notionalLocal += shares * marketQuote.bidPriceLocal;
    }

    // Block pacing: the pool buys at most this company's per-turn allowance,
    // shared with any sales players made directly since the last turn.
    const pacedNotionalLocal = Math.min(
      notionalLocal,
      poolSellRemainingLocal({
        capLocal: poolSellCapLocal({
          sharePriceLocal: corp.sharePrice ?? 0,
          totalShares: corp.totalShares ?? 0,
          localPerAnchor: fxRateForCorpFromMap(corp, fxByCurrency),
        }),
        turn,
        absorbedTurn: corp.poolSellAbsorbedTurn,
        absorbedLocal: corp.poolSellAbsorbedLocal,
      })
    );
    if (Number.isFinite(pacedNotionalLocal) && pacedNotionalLocal > 0) {
      sellDemands.push({
        currency: marketQuote.currency,
        corporationId: corpIdStr,
        notionalLocal: pacedNotionalLocal,
      });
    }
  }

  const openingPoolCash = new Map<CurrencyCode, number>();
  for (const [currency, pool] of equityPools) {
    openingPoolCash.set(currency, Math.max(0, pool.cashLocal ?? 0));
    poolCashRemaining.set(currency, Math.max(0, pool.cashLocal ?? 0));
  }
  const sellBudgetRemaining = allocateEquityPoolSellBudgets({
    cashByCurrency: openingPoolCash,
    demands: sellDemands,
  });

  for (const [corpIdStr, orders] of ordersByCorp) {
    const corp = corpMap.get(corpIdStr);
    if (!corp) continue;

    const marketQuote = marketQuotesByCorp.get(corpIdStr);
    if (!marketQuote) continue;
    // Target corp's FX rate, applied to every local-currency amount in this
    // corp's fill loop (price × shares, escrow diffs, proceeds).
    const targetFxRate = fxRateForCorpFromMap(corp, fxByCurrency);
    let availableFloat: number = corp.publicFloat ?? 0;
    // Running issuer treasury (local currency) — sell fills are capped to it,
    // buy fills top it up. Starts from the corp's current liquidCapital.
    let treasuryRemaining = corp.liquidCapital ?? 0;
    let treasuryDelta = 0;
    const corpCurrencyCode = resolveCorpLiquidCurrencyCode(corp) as CurrencyCode | undefined;

    // Expire stale resting character limit orders (7-day TTL) and restore escrow or reserved shares.
    for (const order of orders) {
      if (
        order.placerFundId ||
        order.placerCorporationId ||
        !order.characterId ||
        order.sharesRemaining <= 0
      )
        continue;
      if (!isShareOrderExpired(order.createdAt, now)) continue;
      const cid = order.characterId.toString();
      if (order.type === "buy" && order.escrowAmount > 0) {
        const refundAnchor =
          order.escrowAnchor != null && order.escrowAnchor > 0
            ? order.escrowAnchor
            : corpLiquidCapitalToAnchor(order.escrowAmount, corp, targetFxRate);
        charCashAdjustments.set(cid, (charCashAdjustments.get(cid) ?? 0) + refundAnchor);
      } else if (order.type === "sell" && order.sharesDebitedAtCreation === true) {
        const delta = corpShareholderUpdates.get(corpIdStr) ?? new Map<string, ShareDelta>();
        const existing = delta.get(cid) ?? { delta: 0 };
        const holder = (corp.shareholders ?? []).find((sh) => sh.characterId?.toString() === cid);
        const priorTerms =
          existing.holdingTerms ??
          positionHoldingTerms(
            anchorHoldingPosition(holder ?? { shares: 0 }, targetFxRate),
            turn,
            0
          );
        const restoredPriceAnchor = corpLiquidCapitalToAnchor(
          order.pricePerShare,
          corp,
          targetFxRate
        );
        const restoredTerms =
          order.holdingTerms ??
          purchasedHoldingTerms(order.sharesRemaining, restoredPriceAnchor, turn);
        delta.set(cid, {
          delta: existing.delta + order.sharesRemaining,
          pricePerShare: existing.pricePerShare ?? restoredPriceAnchor,
          holdingTerms: mergeHoldingTerms(priorTerms, restoredTerms, turn),
        });
        corpShareholderUpdates.set(corpIdStr, delta);
      }
      const hadEscrowAnchor = order.escrowAnchor != null;
      order.sharesRemaining = 0;
      order.escrowAmount = 0;
      if (hadEscrowAnchor) order.escrowAnchor = 0;
      orderFillOps.push({
        updateOne: {
          filter: { _id: order._id },
          update: {
            $set: {
              sharesRemaining: 0,
              escrowAmount: 0,
              ...(hadEscrowAnchor ? { escrowAnchor: 0 } : {}),
              status: "cancelled",
              updatedAt: now,
            },
          },
        },
      });
    }

    // Peer-to-peer crossing pass for resting character limit orders before pool fills.
    const orderById = new Map(orders.map((o) => [o._id.toString(), o]));
    const p2pFills = crossShareOrders(
      orders
        .filter(
          (o) => !o.placerFundId && !o.placerCorporationId && o.characterId && o.sharesRemaining > 0
        )
        .map((o) => {
          const cid = o.characterId!.toString();
          const held =
            o.type === "sell" && o.sharesDebitedAtCreation !== true
              ? ((corp.shareholders ?? []).find((sh) => sh.characterId?.toString() === cid)
                  ?.shares ?? 0) + (corpShareholderUpdates.get(corpIdStr)?.get(cid)?.delta ?? 0)
              : undefined;
          return {
            id: o._id.toString(),
            type: o.type,
            characterId: cid,
            pricePerShare: o.pricePerShare,
            sharesRemaining: o.sharesRemaining,
            createdAtMs: o.createdAt instanceof Date ? o.createdAt.getTime() : 0,
            ...(held !== undefined ? { availableShares: Math.max(0, held) } : {}),
          };
        })
    );

    for (const fill of p2pFills) {
      const buyOrder = orderById.get(fill.buyOrderId);
      const sellOrder = orderById.get(fill.sellOrderId);
      if (!buyOrder || !sellOrder || !buyOrder.characterId || !sellOrder.characterId) continue;

      const execPriceLocal = fill.executionPrice;
      const execPriceAnchor = corpLiquidCapitalToAnchor(execPriceLocal, corp, targetFxRate);
      const proceedsAnchor = corpLiquidCapitalToAnchor(
        fill.shares * execPriceLocal,
        corp,
        targetFxRate
      );
      const buyRefundLocal = fill.shares * Math.max(0, buyOrder.pricePerShare - execPriceLocal);

      const delta = corpShareholderUpdates.get(corpIdStr) ?? new Map<string, ShareDelta>();
      const buyerKey = fill.buyerCharacterId;
      const existingBuyer = delta.get(buyerKey) ?? { delta: 0 };
      const buyerHolder = (corp.shareholders ?? []).find(
        (sh) => sh.characterId?.toString() === buyerKey
      );
      const priorBuyerTerms =
        existingBuyer.holdingTerms ??
        positionHoldingTerms(
          anchorHoldingPosition(buyerHolder ?? { shares: 0 }, targetFxRate),
          turn,
          0
        );
      delta.set(buyerKey, {
        delta: existingBuyer.delta + fill.shares,
        pricePerShare: execPriceAnchor,
        holdingTerms: mergeHoldingTerms(
          priorBuyerTerms,
          purchasedHoldingTerms(fill.shares, execPriceAnchor, turn),
          turn
        ),
      });

      if (sellOrder.sharesDebitedAtCreation !== true) {
        const sellerKey = fill.sellerCharacterId;
        const existingSeller = delta.get(sellerKey) ?? { delta: 0 };
        delta.set(sellerKey, {
          ...existingSeller,
          delta: existingSeller.delta - fill.shares,
        });
      }
      corpShareholderUpdates.set(corpIdStr, delta);

      charCashAdjustments.set(
        fill.sellerCharacterId,
        (charCashAdjustments.get(fill.sellerCharacterId) ?? 0) + proceedsAnchor
      );
      if (buyRefundLocal > 0) {
        const refundAnchor = corpLiquidCapitalToAnchor(buyRefundLocal, corp, targetFxRate);
        charCashAdjustments.set(
          fill.buyerCharacterId,
          (charCashAdjustments.get(fill.buyerCharacterId) ?? 0) + refundAnchor
        );
      }

      const buyUnfilledFrac =
        buyOrder.sharesRemaining > 0
          ? (buyOrder.sharesRemaining - fill.shares) / buyOrder.sharesRemaining
          : 0;
      buyOrder.sharesRemaining = Math.max(0, buyOrder.sharesRemaining - fill.shares);
      buyOrder.escrowAmount =
        buyOrder.sharesRemaining > 0 ? buyOrder.escrowAmount * buyUnfilledFrac : 0;
      if (buyOrder.escrowAnchor != null) {
        buyOrder.escrowAnchor =
          buyOrder.sharesRemaining > 0 ? buyOrder.escrowAnchor * buyUnfilledFrac : 0;
      }

      sellOrder.sharesRemaining = Math.max(0, sellOrder.sharesRemaining - fill.shares);

      historyEmits.push({
        corporationId: new ObjectId(corpIdStr),
        kind: "limit_fill",
        shares: fill.shares,
        pricePerShareAnchor: execPriceAnchor,
        corpCurrencyCode,
        fromPartyRef: { characterId: sellOrder.characterId },
        toPartyRef: { characterId: buyOrder.characterId },
      });

      orderFillOps.push(
        {
          updateOne: {
            filter: { _id: buyOrder._id },
            update: {
              $set: {
                sharesRemaining: buyOrder.sharesRemaining,
                escrowAmount: buyOrder.escrowAmount,
                status: buyOrder.sharesRemaining === 0 ? "filled" : "open",
                updatedAt: now,
              },
            },
          },
        },
        {
          updateOne: {
            filter: { _id: sellOrder._id },
            update: {
              $set: {
                sharesRemaining: sellOrder.sharesRemaining,
                status: sellOrder.sharesRemaining === 0 ? "filled" : "open",
                updatedAt: now,
              },
            },
          },
        }
      );
    }

    for (const order of orders) {
      if (order.sharesRemaining <= 0) continue;
      const charIdStr = order.characterId?.toString();
      const currentPrice =
        order.type === "buy" ? marketQuote.askPriceLocal : marketQuote.bidPriceLocal;

      if (order.type === "buy" && currentPrice <= order.pricePerShare) {
        // Fill buy order if public float has shares
        const toFill = Math.min(order.sharesRemaining, availableFloat);
        if (toFill <= 0) continue;

        const actualCostLocal = toFill * currentPrice;
        const filled = toFill >= order.sharesRemaining;
        // Refund only the FILLED shares' below-limit savings (paid limit price,
        // executed at lower market price). The branch guard guarantees
        // currentPrice <= order.pricePerShare, so this is >= 0. For a full fill
        // this equals the old `order.escrowAmount - actualCostLocal`. On a
        // partial fill, the unfilled shares' escrow stays reserved on the order
        // (see escrowAmount/escrowAnchor below) so cancel refunds it later —
        // refunding the whole remainder here would double-count it.
        const refundLocal = toFill * (order.pricePerShare - currentPrice); // local currency
        // Share-proportional residual escrow for the unfilled portion (FX-stable).
        const unfilledFraction = (order.sharesRemaining - toFill) / order.sharesRemaining;
        const residualEscrowLocal = order.escrowAmount * unfilledFraction;
        const residualEscrowAnchor = (order.escrowAnchor ?? 0) * unfilledFraction;

        if (order.placerFundId) {
          // ── Index-fund-owned buy fill ────────────────────────────────────
          // Mirrors the character path exactly, but credits go to the fund's
          // cap-table entry (fundId) and unused-escrow refunds go to the fund's
          // cashAnchor. Treasury/float deltas are identical to a char buy, so
          // the issuer still receives the buyer payment (money conserved).
          const fundIdStr = order.placerFundId.toString();
          const fundDelta = fundShareholderUpdates.get(corpIdStr) ?? new Map<string, ShareDelta>();
          const existingFund = fundDelta.get(fundIdStr) ?? { delta: 0 };
          fundDelta.set(fundIdStr, {
            delta: existingFund.delta + toFill,
            pricePerShare: currentPrice,
          });
          fundShareholderUpdates.set(corpIdStr, fundDelta);

          if (refundLocal > 0) {
            const refundAnchor = corpLiquidCapitalToAnchor(refundLocal, corp, targetFxRate);
            fundCashAdjustments.set(
              fundIdStr,
              (fundCashAdjustments.get(fundIdStr) ?? 0) + refundAnchor
            );
          }

          availableFloat -= toFill;
          corpFloatDeltas.set(corpIdStr, (corpFloatDeltas.get(corpIdStr) ?? 0) - toFill);

          if (marketQuote.active) {
            poolCashRemaining.set(
              marketQuote.currency,
              (poolCashRemaining.get(marketQuote.currency) ?? 0) + actualCostLocal
            );
            const flow = poolFlows.get(marketQuote.currency) ?? {
              purchasesIn: 0,
              salesOut: 0,
            };
            flow.purchasesIn += actualCostLocal;
            poolFlows.set(marketQuote.currency, flow);
          } else {
            treasuryRemaining += actualCostLocal;
            treasuryDelta += actualCostLocal;
          }

          historyEmits.push({
            corporationId: new ObjectId(corpIdStr),
            kind: "limit_fill",
            shares: toFill,
            pricePerShareAnchor: corpLiquidCapitalToAnchor(currentPrice, corp, targetFxRate),
            corpCurrencyCode,
            // Fund holders aren't a char/corp party ref; record float→null buy.
            toPartyRef: undefined,
          });

          // Reserve the unfilled shares' escrow (both local and anchor) on
          // partial fills so a later cancel refunds exactly that portion.
          orderFillOps.push({
            updateOne: {
              filter: { _id: order._id },
              update: {
                $set: {
                  sharesRemaining: filled ? 0 : order.sharesRemaining - toFill,
                  escrowAmount: filled ? 0 : residualEscrowLocal,
                  escrowAnchor: filled ? 0 : residualEscrowAnchor,
                  status: filled ? "filled" : "open",
                  updatedAt: now,
                },
              },
            },
          });
          continue;
        }

        if (!charIdStr) continue;

        // Credit shares. Record the fill price so a brand-new shareholder entry
        // gets its avgCostPerShare stamped (matches /shares/buy convention).
        const delta = corpShareholderUpdates.get(corpIdStr) ?? new Map<string, ShareDelta>();
        const existing = delta.get(charIdStr) ?? { delta: 0 };
        const holder = corp.shareholders?.find((row) => row.characterId?.toString() === charIdStr);
        const priorTerms =
          existing.holdingTerms ??
          positionHoldingTerms(
            anchorHoldingPosition(holder ?? { shares: 0 }, targetFxRate),
            turn,
            0
          );
        const fillPriceAnchor = corpLiquidCapitalToAnchor(currentPrice, corp, targetFxRate);
        delta.set(charIdStr, {
          delta: existing.delta + toFill,
          pricePerShare: fillPriceAnchor,
          holdingTerms: mergeHoldingTerms(
            priorTerms,
            purchasedHoldingTerms(toFill, fillPriceAnchor, turn),
            turn
          ),
        });
        corpShareholderUpdates.set(corpIdStr, delta);

        // Refund unused escrow (paid limit price, filled at lower market price).
        // Normalize local → ₳ so the per-character map can aggregate correctly
        // across fills in multiple target currencies.
        if (refundLocal > 0) {
          const refundAnchor = corpLiquidCapitalToAnchor(refundLocal, corp, targetFxRate);
          charCashAdjustments.set(
            charIdStr,
            (charCashAdjustments.get(charIdStr) ?? 0) + refundAnchor
          );
        }

        availableFloat -= toFill;
        corpFloatDeltas.set(corpIdStr, (corpFloatDeltas.get(corpIdStr) ?? 0) - toFill);

        if (marketQuote.active) {
          poolCashRemaining.set(
            marketQuote.currency,
            (poolCashRemaining.get(marketQuote.currency) ?? 0) + actualCostLocal
          );
          const flow = poolFlows.get(marketQuote.currency) ?? { purchasesIn: 0, salesOut: 0 };
          flow.purchasesIn += actualCostLocal;
          poolFlows.set(marketQuote.currency, flow);
        } else {
          treasuryRemaining += actualCostLocal;
          treasuryDelta += actualCostLocal;
        }

        // Queue history entry — buy: from = float (null), to = character.
        // currentPrice (= corp.sharePrice) is stored in the target corp's
        // liquidCurrencyCode (Option B, v0.2.6); convert to ₳ for the audit row.
        historyEmits.push({
          corporationId: new ObjectId(corpIdStr),
          kind: "limit_fill",
          shares: toFill,
          pricePerShareAnchor: corpLiquidCapitalToAnchor(currentPrice, corp, targetFxRate),
          corpCurrencyCode,
          toPartyRef: { characterId: order.characterId },
        });

        orderFillOps.push({
          updateOne: {
            filter: { _id: order._id },
            update: {
              $set: {
                sharesRemaining: filled ? 0 : order.sharesRemaining - toFill,
                escrowAmount: filled ? 0 : residualEscrowLocal,
                status: filled ? "filled" : "open",
                updatedAt: now,
              },
            },
          },
        });
      } else if (order.type === "sell" && currentPrice >= order.pricePerShare) {
        // Fund-owned asks are executable peer quotes. They intentionally do
        // not auto-fill against the issuer treasury: doing so would guarantee
        // the liquidity provider an exit and would bypass the guarded dual
        // debit of its cap-table and fund holdings ledgers.
        if (order.placerFundId) continue;
        // Character sell orders are not debited at placement, so a reverse split
        // (or any later sale) can leave sharesRemaining above the live holding.
        // Cap here so the fill cannot drive the seller negative or dump a
        // pre-split share count into the float.
        let toFill = order.sharesRemaining;
        if (!order.placerCorporationId && charIdStr && order.sharesDebitedAtCreation !== true) {
          const held =
            (corp.shareholders ?? []).find((sh) => sh.characterId?.toString() === charIdStr)
              ?.shares ?? 0;
          const alreadyDebited = corpShareholderUpdates.get(corpIdStr)?.get(charIdStr)?.delta ?? 0;
          const available = Math.max(0, held + alreadyDebited);
          toFill = Math.min(toFill, available);
        }
        if (marketQuote.active) {
          const corporationBudget =
            sellBudgetRemaining.get(marketQuote.currency)?.get(corpIdStr) ?? 0;
          const cashAvailable = Math.min(
            poolCashRemaining.get(marketQuote.currency) ?? 0,
            corporationBudget
          );
          const cashLimitedShares =
            currentPrice > 0 ? Math.floor((cashAvailable + 1e-9) / currentPrice) : 0;
          toFill = Math.min(toFill, cashLimitedShares);
        }
        if (toFill <= 0) continue;

        const proceedsLocal = toFill * currentPrice;
        if (marketQuote.active) {
          const remainingCash = poolCashRemaining.get(marketQuote.currency) ?? 0;
          poolCashRemaining.set(marketQuote.currency, remainingCash - proceedsLocal);
          const currencyBudgets = sellBudgetRemaining.get(marketQuote.currency);
          if (currencyBudgets) {
            const remainingBudget = currencyBudgets.get(corpIdStr) ?? 0;
            currencyBudgets.set(corpIdStr, Math.max(0, remainingBudget - proceedsLocal));
          }
          const flow = poolFlows.get(marketQuote.currency) ?? { purchasesIn: 0, salesOut: 0 };
          flow.salesOut += proceedsLocal;
          poolFlows.set(marketQuote.currency, flow);
          poolSellAbsorbed.set(corpIdStr, (poolSellAbsorbed.get(corpIdStr) ?? 0) + proceedsLocal);
        } else {
          // Compatibility fallback for worlds without a pool.
          if (treasuryRemaining < proceedsLocal) continue;
          treasuryRemaining -= proceedsLocal;
          treasuryDelta -= proceedsLocal;
        }
        const proceedsAnchor = corpLiquidCapitalToAnchor(proceedsLocal, corp, targetFxRate);
        let sellerHoldingTerms: ShareHoldingTerms | undefined;
        let reservedRemainingTerms: ShareHoldingTerms | undefined;
        if (!order.placerCorporationId && charIdStr) {
          const holder = corp.shareholders?.find(
            (row) => row.characterId?.toString() === charIdStr
          );
          const terms = order.sharesDebitedAtCreation
            ? positionHoldingTerms(
                { shares: order.sharesRemaining, holdingTerms: order.holdingTerms },
                turn,
                proceedsAnchor / toFill
              )
            : (corpShareholderUpdates.get(corpIdStr)?.get(charIdStr)?.holdingTerms ??
              positionHoldingTerms(
                anchorHoldingPosition(holder ?? { shares: 0 }, targetFxRate),
                turn,
                proceedsAnchor / toFill
              ));
          const selected = takeReservedHoldingShares(terms, toFill, turn);
          sellerHoldingTerms = selected.taken;
          reservedRemainingTerms = selected.remaining;
        }

        // Corp sell orders: pay the placing corporation, not the CEO character.
        // Character sell orders: pay the character directly.
        if (order.placerCorporationId) {
          const placerIdStr = order.placerCorporationId.toString();
          corpCashAdjustments.set(
            placerIdStr,
            (corpCashAdjustments.get(placerIdStr) ?? 0) + proceedsAnchor
          );
        } else if (charIdStr) {
          charCashAdjustments.set(
            charIdStr,
            (charCashAdjustments.get(charIdStr) ?? 0) + proceedsAnchor
          );
        }

        // Shares go to public float
        availableFloat += toFill;
        corpFloatDeltas.set(corpIdStr, (corpFloatDeltas.get(corpIdStr) ?? 0) + toFill);

        // Corp sell orders already debited shares from the corp's shareholder
        // entry at order-creation time. New character sell orders do the same;
        // legacy rows without the marker only reserved shares and still need a
        // debit at fill time.
        if (!order.placerCorporationId && charIdStr && order.sharesDebitedAtCreation !== true) {
          const delta = corpShareholderUpdates.get(corpIdStr) ?? new Map<string, ShareDelta>();
          const existing = delta.get(charIdStr) ?? { delta: 0 };
          delta.set(charIdStr, {
            delta: existing.delta - toFill,
            holdingTerms: reservedRemainingTerms,
          });
          corpShareholderUpdates.set(corpIdStr, delta);
        }

        // Queue history entry — sell: from = seller, to = float (null).
        // order.pricePerShare is stored in the target corp's liquidCurrencyCode
        // (Option B); convert to ₳ for the audit row.
        historyEmits.push({
          corporationId: new ObjectId(corpIdStr),
          kind: "limit_fill",
          shares: toFill,
          sellerHoldingTerms,
          taxCreditId: order._id.toHexString() + ":" + turn + ":" + order.sharesRemaining,
          pricePerShareAnchor: corpLiquidCapitalToAnchor(currentPrice, corp, targetFxRate),
          corpCurrencyCode,
          fromPartyRef: order.placerCorporationId
            ? { corporationId: order.placerCorporationId }
            : { characterId: order.characterId },
        });

        const filled = toFill >= order.sharesRemaining;
        orderFillOps.push({
          updateOne: {
            filter: { _id: order._id },
            update: {
              $set: {
                sharesRemaining: filled ? 0 : order.sharesRemaining - toFill,
                status: filled ? "filled" : "open",
                ...(order.sharesDebitedAtCreation && reservedRemainingTerms
                  ? { holdingTerms: reservedRemainingTerms }
                  : {}),
                updatedAt: now,
              },
            },
          },
        });
      }
    }

    if (treasuryDelta !== 0) corpTreasuryDeltas.set(corpIdStr, treasuryDelta);
  }

  // Commit each currency's net dealer cash leg before any shares move. The
  // turn lock prevents API trades from interleaving; the filter is still a
  // final guard against an unexpected concurrent debit.
  const poolOps: AnyBulkWriteOperation<EquityMarketPool>[] = [];
  for (const [currency, flow] of poolFlows) {
    const purchasesIn = Math.round(flow.purchasesIn * 100) / 100;
    const salesOut = Math.round(flow.salesOut * 100) / 100;
    const net = Math.round((purchasesIn - salesOut) * 100) / 100;
    poolOps.push({
      updateOne: {
        filter: {
          _id: currency,
          ...(net < 0 ? { cashLocal: { $gte: -net } } : {}),
        },
        update: {
          $inc: {
            cashLocal: net,
            ...(purchasesIn > 0 ? { "lifetime.purchasesIn": purchasesIn } : {}),
            ...(salesOut > 0 ? { "lifetime.salesOut": salesOut } : {}),
          },
          $set: { updatedAt: now },
        },
      },
    });
  }
  if (
    poolOps.length &&
    (await equityMarketPoolsCollection<EquityMarketPool>(db).bulkWrite(poolOps)).matchedCount !==
      poolOps.length
  )
    throw new Error("Equity market pools could not settle queued share orders");

  // Apply corporation shareholder updates atomically (per-character positional ops)
  // Phase 1: $inc existing shareholder entries + float/trade updates per corp
  const incOps: {
    updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> };
  }[] = [];
  // Track which (corp, char) pairs need a $push if they don't have an existing entry.
  // pricePerShare (₳) is stamped on the new entry as avgCostPerShare so portfolio
  // cost-basis / PnL display works for orders filled by the turn processor.
  const pushNeeded: {
    corpId: ObjectId;
    charId: ObjectId;
    delta: number;
    pricePerShare?: number;
    holdingTerms?: ShareHoldingTerms;
  }[] = [];

  for (const [corpIdStr, charDeltas] of corpShareholderUpdates) {
    const corp = corpMap.get(corpIdStr);
    if (!corp) continue;

    const existingCharIds = new Set(
      (corp.shareholders ?? [])
        .filter((sh) => sh.characterId)
        .map((sh) => sh.characterId!.toString())
    );

    const floatDelta = corpFloatDeltas.get(corpIdStr) ?? 0;

    // One update per corp for float delta
    if (floatDelta !== 0) {
      incOps.push({
        updateOne: {
          filter: { _id: new ObjectId(corpIdStr) },
          update: {
            $inc: { publicFloat: floatDelta },
            $set: { updatedAt: now },
          },
        },
      });
    }

    for (const [charIdStr, { delta, pricePerShare, holdingTerms }] of charDeltas) {
      if (existingCharIds.has(charIdStr)) {
        // Atomic positional $inc on existing entry
        incOps.push({
          updateOne: {
            filter: {
              _id: new ObjectId(corpIdStr),
              "shareholders.characterId": new ObjectId(charIdStr),
            },
            update: {
              $inc: { "shareholders.$.shares": delta },
              $set: {
                updatedAt: now,
                ...(holdingTerms
                  ? {
                      "shareholders.$.avgCostBasisUnit": "anchor",
                      ...(holdingTaxActive ? { "shareholders.$.holdingTerms": holdingTerms } : {}),
                      "shareholders.$.avgCostPerShare": holdingShares(holdingTerms)
                        ? holdingCostBasis(holdingTerms) / holdingShares(holdingTerms)
                        : 0,
                    }
                  : {}),
              },
            },
          },
        });
      } else {
        pushNeeded.push({
          corpId: new ObjectId(corpIdStr),
          charId: new ObjectId(charIdStr),
          delta,
          pricePerShare,
          holdingTerms,
        });
      }
    }
  }

  // Apply float deltas for corps with only sell-order fills (no buy-order shareholder changes)
  for (const [corpIdStr, floatDelta] of corpFloatDeltas) {
    if (!corpShareholderUpdates.has(corpIdStr) && floatDelta !== 0) {
      incOps.push({
        updateOne: {
          filter: { _id: new ObjectId(corpIdStr) },
          update: {
            $inc: { publicFloat: floatDelta },
            $set: { updatedAt: now },
          },
        },
      });
    }
  }

  if (orderFillOps.length > 0) {
    await shareOrdersCollection<Document>(db).bulkWrite(orderFillOps);
  }
  if (incOps.length > 0) {
    await corporationsCollection(db).bulkWrite(incOps);
  }
  await recordPoolSellAbsorbed(db, poolSellAbsorbed, turn, (id) => new ObjectId(id));
  // Phase 2: $push for new shareholder entries that didn't exist at read time.
  // Include avgCostPerShare so the pushed entry matches the shape /shares/buy
  // writes — otherwise portfolio PnL display shows "-" for these holdings.
  if (pushNeeded.length > 0) {
    const pushOps = pushNeeded.map(({ corpId, charId, delta, pricePerShare, holdingTerms }) => ({
      updateOne: {
        filter: { _id: corpId },
        update: {
          $push: {
            shareholders: {
              characterId: charId,
              shares: delta,
              ...(pricePerShare !== undefined
                ? { avgCostPerShare: pricePerShare, avgCostBasisUnit: "anchor" as const }
                : {}),
              ...(holdingTerms && holdingTaxActive
                ? {
                    holdingTerms,
                    avgCostPerShare: holdingShares(holdingTerms)
                      ? holdingCostBasis(holdingTerms) / holdingShares(holdingTerms)
                      : 0,
                  }
                : {}),
            },
          },
          $set: { updatedAt: now },
        },
      },
    }));
    await corporationsCollection(db).bulkWrite(pushOps);
  }
  if (charCashAdjustments.size > 0) {
    const forexEnabled = await isForexEnabled();
    personalForexEnabled = forexEnabled;
    const adjCharIds = [...charCashAdjustments.keys()].map((id) => new ObjectId(id));
    const adjChars = await charactersCollection(db)
      .find({ _id: { $in: adjCharIds } })
      .project<{ _id: ObjectId; countryId: string }>({ _id: 1, countryId: 1 })
      .toArray();
    const charCountryMap = new Map(adjChars.map((c) => [c._id.toString(), c.countryId]));
    const withholdingContexts = await loadStockWithholdingContexts(
      db,
      adjCharIds.map((id) => ({ id, collection: "characters" as const })),
      turn
    );
    const receiptsByCharacter = new Map<string, PendingStockTaxReceipt[]>();
    if (holdingTaxActive)
      for (const fill of historyEmits) {
        const id = fill.fromPartyRef?.characterId?.toString();
        if (!id || !fill.sellerHoldingTerms || !fill.taxCreditId) continue;
        const country = charCountryMap.get(id) ?? "US";
        const currency =
          COUNTRY_CURRENCY_MAP[country as keyof typeof COUNTRY_CURRENCY_MAP] ?? "USD";
        const proceedsAnchor = fill.shares * fill.pricePerShareAnchor;
        const receipts = receiptsByCharacter.get(id) ?? [];
        receipts.push(
          withholdStockReceipt(
            pendingStockTaxReceipt({
              id: fill.taxCreditId,
              currencyCode: currency,
              holdingTerms: fill.sellerHoldingTerms,
              proceedsAnchor,
              proceedsCredited: forexEnabled
                ? proceedsAnchor * (fxByCurrency.get(currency) ?? 1)
                : proceedsAnchor,
              saleTurn: turn,
              assessmentTurn: turn,
            }),
            withholdingContexts.get("characters:" + id)
          )
        );
        receiptsByCharacter.set(id, receipts);
      }

    // Map values are ₳ (normalized at attribution). Convert to each character's
    // home currency for the wallet credit.
    const charOps = [...charCashAdjustments.entries()].map(([charIdStr, amountAnchor]) => {
      const countryId = charCountryMap.get(charIdStr) ?? "US";
      const currency: CurrencyCode =
        COUNTRY_CURRENCY_MAP[countryId as keyof typeof COUNTRY_CURRENCY_MAP] ?? "USD";
      const rate = fxByCurrency.get(currency) ?? 1.0;
      const amountInCurrency = forexEnabled ? amountAnchor * rate : amountAnchor;
      const receipts = receiptsByCharacter.get(charIdStr);
      const netAmount =
        amountInCurrency -
        (receipts ?? []).reduce(
          (sum, receipt) => sum + (receipt.withholding?.walletAmount ?? 0),
          0
        );
      const operation = buildPersonalBalanceBulkOp(
        new ObjectId(charIdStr),
        netAmount,
        currency,
        forexEnabled
      );
      return {
        updateOne: {
          ...operation.updateOne,
          update: {
            ...operation.updateOne.update,
            ...(receipts?.length
              ? { $push: { pendingStockTaxReceipts: { $each: receipts } } }
              : {}),
          },
        },
      };
    });
    await charactersCollection(db).bulkWrite(charOps);
  }

  // Pay corporations that had sell orders filled (proceeds → liquidCapital).
  // Map values are ₳ (normalized at attribution); each corp's liquidCapital is
  // in its home currency, so convert on payout.
  if (corpCashAdjustments.size > 0) {
    const corpPayOps = [...corpCashAdjustments.entries()].map(([corpIdStr, amount]) => {
      const corp = corpMap.get(corpIdStr);
      // Use the resolver so corps with `countryId` but no `liquidCurrencyCode`
      // stamped yet fall back to COUNTRY_CURRENCY_MAP — otherwise the amount
      // lands as raw ₳ in a local-denominated liquidCapital field.
      const code = corp ? resolveCorpLiquidCurrencyCode(corp) : undefined;
      // USD floats against ₳ like every other forex-active currency — must use
      // the live rate, not 1.0. See invariant in corporationCapital.ts:13-17.
      const rate = code ? (fxByCurrency.get(code) ?? 1.0) : 1.0;
      const credit = anchorToCorpCapital(amount, code, rate);
      return {
        updateOne: {
          filter: { _id: new ObjectId(corpIdStr) },
          update: { $inc: { liquidCapital: credit }, $set: { updatedAt: now } },
        },
      };
    });
    await corporationsCollection(db).bulkWrite(corpPayOps);
  }

  // Legacy fallback for worlds without a currency pool.
  if (corpTreasuryDeltas.size > 0) {
    const treasuryOps = [...corpTreasuryDeltas.entries()]
      .filter(([, delta]) => delta !== 0)
      .map(([corpIdStr, delta]) => ({
        updateOne: {
          filter: { _id: new ObjectId(corpIdStr) },
          update: { $inc: { liquidCapital: delta }, $set: { updatedAt: now } },
        },
      }));
    if (treasuryOps.length > 0) {
      await corporationsCollection(db).bulkWrite(treasuryOps);
    }
  }

  // ── Index-fund buy fills ─────────────────────────────────────────────────
  // Credit fund cap-table holdings for each (corp, fund) buy fill, then refund
  // unused escrow to each fund's cashAnchor. Float deltas were already applied
  // above (corpFloatDeltas), so pass shares-only credits here (no extra float
  // $inc because that would double-decrement). Pool-backed fills have already posted
  // the matching buyer cash leg above.
  if (fundShareholderUpdates.size > 0) {
    const fundIds = [
      ...new Set(
        [...fundShareholderUpdates.values()].flatMap((fundDeltas) => [...fundDeltas.keys()])
      ),
    ];
    const funds = await indexFundsCollection(db)
      .find({ _id: { $in: fundIds.map((id) => new ObjectId(id)) } })
      .project<Pick<IndexFund, "_id" | "holdings">>({ _id: 1, holdings: 1 })
      .toArray();
    const fundMap = new Map(funds.map((fund) => [fund._id.toString(), fund]));
    const fundCapTableOps: {
      updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> };
    }[] = [];
    const fundHoldingOps: {
      updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> };
    }[] = [];
    for (const [corpIdStr, fundDeltas] of fundShareholderUpdates) {
      const corp = corpMap.get(corpIdStr);
      if (!corp) continue;
      const targetFxRate = fxRateForCorpFromMap(corp, fxByCurrency);
      for (const [fundIdStr, { delta, pricePerShare }] of fundDeltas) {
        if (delta <= 0) continue;
        // Stamp ₳ cost basis on the fund holding (pricePerShare is corp-local).
        const fillPriceAnchor = corpLiquidCapitalToAnchor(pricePerShare ?? 0, corp, targetFxRate);
        const fundId = new ObjectId(fundIdStr);
        const existing = corp.shareholders?.find(
          (shareholder) => shareholder.fundId?.toString() === fundIdStr
        );
        if (existing) {
          const existingShares = existing.shares ?? 0;
          const oldAvg = existing.avgCostPerShare ?? fillPriceAnchor;
          const avgCostPerShare =
            existingShares > 0
              ? (existingShares * oldAvg + delta * fillPriceAnchor) / (existingShares + delta)
              : fillPriceAnchor;
          fundCapTableOps.push({
            updateOne: {
              filter: { _id: new ObjectId(corpIdStr), "shareholders.fundId": fundId },
              update: {
                $inc: { "shareholders.$.shares": delta },
                $set: { "shareholders.$.avgCostPerShare": avgCostPerShare, updatedAt: now },
              },
            },
          });
        } else {
          fundCapTableOps.push({
            updateOne: {
              filter: { _id: new ObjectId(corpIdStr) },
              update: {
                $push: {
                  shareholders: { fundId, shares: delta, avgCostPerShare: fillPriceAnchor },
                },
                $set: { updatedAt: now },
              },
            },
          });
        }
        const holding = fundMap
          .get(fundIdStr)
          ?.holdings?.find((item) => item.corporationId.toString() === corpIdStr);
        if (holding) {
          const newShares = holding.shares + delta;
          const avgCostPerShareAnchor =
            holding.avgCostPerShareAnchor !== undefined
              ? (holding.shares * holding.avgCostPerShareAnchor + delta * fillPriceAnchor) /
                newShares
              : fillPriceAnchor;
          fundHoldingOps.push({
            updateOne: {
              filter: {
                _id: fundId,
                "holdings.corporationId": new ObjectId(corpIdStr),
              },
              update: {
                $inc: { "holdings.$.shares": delta },
                $set: {
                  "holdings.$.avgCostPerShareAnchor": avgCostPerShareAnchor,
                  "holdings.$.lastValueAnchor": newShares * fillPriceAnchor,
                  updatedAt: now,
                },
              },
            },
          });
        } else {
          fundHoldingOps.push({
            updateOne: {
              filter: { _id: fundId },
              update: {
                $push: {
                  holdings: {
                    corporationId: new ObjectId(corpIdStr),
                    shares: delta,
                    avgCostPerShareAnchor: fillPriceAnchor,
                    lastValueAnchor: delta * fillPriceAnchor,
                  },
                },
                $set: { updatedAt: now },
              },
            },
          });
        }
      }
    }
    if (fundCapTableOps.length > 0) {
      await corporationsCollection(db).bulkWrite(fundCapTableOps);
    }
    if (fundHoldingOps.length > 0) {
      await indexFundsCollection<Document>(db).bulkWrite(fundHoldingOps);
    }
  }

  if (fundCashAdjustments.size > 0) {
    const fundRefundOps = [...fundCashAdjustments.entries()]
      .filter(([, amount]) => amount > 0)
      .map(([fundIdStr, amount]) => ({
        updateOne: {
          filter: { _id: new ObjectId(fundIdStr) },
          update: { $inc: { cashAnchor: amount }, $set: { updatedAt: now } },
        },
      }));
    if (fundRefundOps.length > 0) {
      await indexFundsCollection<Document>(db).bulkWrite(fundRefundOps);
    }
    // #992 tranche 4: one aggregate stock_order_refund row per fund for the
    // unused-escrow refunds just credited above (partial fills execute below
    // the limit price). Aggregated per fund because the map already nets every
    // fill in this pass; the placement escrow rows (stock_order_escrow, same
    // order_escrow reason) net against these per currency. One batched fund
    // read supplies the currency map — no per-fund round trip. A fund with no
    // doc moves no cash and emits nothing.
    const refundedFundIds = [...fundCashAdjustments.entries()]
      .filter(([, amount]) => amount > 0)
      .map(([fundIdStr]) => fundIdStr);
    if (refundedFundIds.length > 0) {
      const refundedFunds = await indexFundsCollection(db)
        .find({ _id: { $in: refundedFundIds.map((id) => new ObjectId(id)) } })
        .project<{ _id: ObjectId; name: string; anchorCurrencyCode: string }>({
          _id: 1,
          name: 1,
          anchorCurrencyCode: 1,
        })
        .toArray();
      const fundById = new Map(refundedFunds.map((f) => [f._id.toString(), f]));
      const thresholds = await loadTxThresholds(db);
      await emitTxBulk(
        db,
        refundedFundIds.flatMap((fundIdStr) => {
          const fund = fundById.get(fundIdStr);
          const amount = fundCashAdjustments.get(fundIdStr) ?? 0;
          if (!fund || !(amount > 0)) return [];
          return [
            {
              type: "stock_order_refund" as const,
              turn,
              createdAt: now,
              subjectType: "fund" as const,
              subjectId: new ObjectId(fundIdStr),
              subjectName: fund.name,
              amount,
              anchorAmount: amount,
              currencyCode: fund.anchorCurrencyCode as IndexFund["anchorCurrencyCode"],
              counterpartyType: "system" as const,
              counterpartyName: "Order book escrow",
              meta: {
                source: "turn-fill-partial-refund",
                escrowAmountAnchor: amount,
              },
            },
          ];
        }),
        thresholds
      );
    }
  }

  // Resolve party display names in a batch and emit history rows. Trade-history
  // writes are best-effort; they must not roll back any share movement above.
  if (historyEmits.length > 0) {
    const charIdSet = new Set<string>();
    const corpIdSet = new Set<string>();
    for (const emit of historyEmits) {
      if (emit.fromPartyRef?.characterId) charIdSet.add(emit.fromPartyRef.characterId.toString());
      if (emit.toPartyRef?.characterId) charIdSet.add(emit.toPartyRef.characterId.toString());
      if (emit.fromPartyRef?.corporationId)
        corpIdSet.add(emit.fromPartyRef.corporationId.toString());
      if (emit.toPartyRef?.corporationId) corpIdSet.add(emit.toPartyRef.corporationId.toString());
    }

    const [nameChars, nameCorps] = await Promise.all([
      charIdSet.size > 0
        ? charactersCollection(db)
            .find({ _id: { $in: [...charIdSet].map((id) => new ObjectId(id)) } })
            .project<{ _id: ObjectId; name: string; countryId?: string }>({
              _id: 1,
              name: 1,
              countryId: 1,
            })
            .toArray()
        : Promise.resolve([] as { _id: ObjectId; name: string }[]),
      corpIdSet.size > 0
        ? corporationsCollection(db)
            .find({ _id: { $in: [...corpIdSet].map((id) => new ObjectId(id)) } })
            .project<{ _id: ObjectId; name: string }>({ _id: 1, name: 1 })
            .toArray()
        : Promise.resolve([] as { _id: ObjectId; name: string }[]),
    ]);
    const charNameMap = new Map(nameChars.map((c) => [c._id.toString(), c.name]));
    const charCountryMap = new Map(
      nameChars.map((c) => [c._id.toString(), "countryId" in c ? c.countryId : "US"])
    );
    const corpNameMap = new Map(nameCorps.map((c) => [c._id.toString(), c.name]));

    const toParty = (
      ref: PendingHistoryEmit["fromPartyRef"] | PendingHistoryEmit["toPartyRef"]
    ): ShareTradeParty | null => {
      if (!ref) return null;
      if (ref.characterId) {
        return {
          characterId: ref.characterId,
          name: charNameMap.get(ref.characterId.toString()) ?? "Unknown character",
        };
      }
      if (ref.corporationId) {
        return {
          corporationId: ref.corporationId,
          name: corpNameMap.get(ref.corporationId.toString()) ?? "Unknown corporation",
        };
      }
      return null;
    };

    const taxableSales = historyEmits.flatMap((emit) => {
      const sellerId = emit.fromPartyRef?.characterId;
      if (!holdingTaxActive || !sellerId || !emit.sellerHoldingTerms) return [];
      const currency =
        COUNTRY_CURRENCY_MAP[
          (charCountryMap.get(sellerId.toString()) ?? "US") as keyof typeof COUNTRY_CURRENCY_MAP
        ] ?? "USD";
      const proceedsAnchor = emit.shares * emit.pricePerShareAnchor;
      const amount = personalForexEnabled
        ? proceedsAnchor * (fxByCurrency.get(currency) ?? 1)
        : proceedsAnchor;
      return [
        {
          type: "stock_trade_sell" as const,
          turn,
          createdAt: now,
          subjectType: "character" as const,
          subjectId: sellerId,
          subjectName: charNameMap.get(sellerId.toString()) ?? "Unknown character",
          amount,
          currencyCode: currency,
          meta: {
            corporationId: emit.corporationId.toString(),
            shares: emit.shares,
            source: "turn_limit_fill",
            stockTax: stockSaleTaxReceipt({
              holdingTerms: emit.sellerHoldingTerms,
              proceedsAnchor,
              proceedsCredited: amount,
              saleTurn: turn,
              assessmentTurn: turn,
            }),
          },
        },
      ];
    });
    if (taxableSales.length) await emitTxBulk(db, taxableSales, await loadTxThresholds(db));

    await recordShareTrades(
      db,
      historyEmits.map((emit) => ({
        corporationId: emit.corporationId,
        kind: emit.kind,
        turn,
        shares: emit.shares,
        pricePerShareAnchor: emit.pricePerShareAnchor,
        corpCurrencyCode: emit.corpCurrencyCode,
        from: toParty(emit.fromPartyRef),
        to: toParty(emit.toPartyRef),
      }))
    );
  }
}
