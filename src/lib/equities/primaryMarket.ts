import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
/** Primary equity underwriting and paced placement of approved unsold shares. */

import { poolLiquidityAllocation } from "@/lib/moneySupply/rules/poolTarget";
import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { EQUITY_MARKET_POOLS_COLLECTION } from "@/lib/db/types/equityMarketPool";
import { issuanceDilutionFactorExpr } from "@/lib/corporations/shareConsolidation";
import { unplacedIpoShares } from "@/lib/corporations/rules/dividendShares";
import { recordShareTrade } from "@/lib/corporations/shareTradeHistory";
import { settlePrimaryUnderwritingFill } from "@/lib/banking/underwritingSettlement";
import { corpLiquidCapitalToAnchor, getCorpFxRate } from "@/lib/currency/corporationCapital";
import { primaryPlaceCapShares } from "./blockPacing";
import { emitTx } from "@/lib/financialTxLog/emit";
import {
  debitEquityPoolGated,
  equityPoolCurrency,
  EQUITY_POOL_M2_SHARE,
  loadEquityQuote,
  readEquityPool,
  refundEquityPoolDebit,
} from "./marketPool";
import { SETTLEMENT_HISTORY_EXCLUDED } from "@/lib/banking/settlementHistory";
import {
  equityCashoutLimitsOn,
  loadCorpBookBasisById,
  loadEquityCashoutLimitsStage,
  loadPrimaryPlacementLimits,
  primaryPlacementLimitsFromBasis,
  recordPrimaryPoolPlacement,
  type LoadedPrimaryPlacementLimits,
} from "./cashoutLimits";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationPrivatizationVotesCollection } from "@/lib/db/repositories/corporationPrivatizationVotes";

/** Maximum share of the pool's equity-liquidity allocation committed to one issue. */
const EQUITY_PRIMARY_COMMIT_SHARE = 0.2;
/** Portion of an approved issue that may be placed on any later turn. */
const EQUITY_PENDING_PLACEMENT_SHARE_PER_TURN = 0.02;
/** Portion of spendable pool cash available to all pending placements each turn. */
const EQUITY_PENDING_CASH_SHARE_PER_TURN = 0.1;
/** Preserve half the target as secondary-market bid depth. */
const EQUITY_PENDING_RESERVE_SHARE = 0.5;

function wholeShares(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function planEquityUnderwriting(input: {
  requestedShares: number;
  poolCashLocal: number;
  poolM2Local?: number;
  poolLiquidityTargetLocal?: number;
  pricePerShareLocal: number;
  /** Block pacing: most shares the pool places this turn (blockPacing.ts). */
  maxPlacedShares?: number;
}): { placedShares: number; unsoldShares: number; capacityLocal: number; fillRatio: number } {
  const requested = wholeShares(input.requestedShares);
  const cash = Math.max(0, input.poolCashLocal);
  const liquidityCash = Math.min(
    cash,
    poolLiquidityAllocation({
      calibratedTarget: input.poolLiquidityTargetLocal,
      m2Local: input.poolM2Local,
      share: EQUITY_POOL_M2_SHARE,
      fallback: cash,
    })
  );
  const capacityLocal = liquidityCash * EQUITY_PRIMARY_COMMIT_SHARE;
  const capacityShares =
    input.pricePerShareLocal > 0 ? Math.floor(capacityLocal / input.pricePerShareLocal) : 0;
  const pacingCap =
    input.maxPlacedShares !== undefined && Number.isFinite(input.maxPlacedShares)
      ? Math.max(0, Math.floor(input.maxPlacedShares))
      : Number.MAX_SAFE_INTEGER;
  const placedShares = Math.min(requested, Math.max(0, capacityShares), pacingCap);
  return {
    placedShares,
    unsoldShares: requested - placedShares,
    capacityLocal,
    fillRatio: requested > 0 ? placedShares / requested : 1,
  };
}

export function pendingEquityPlacementBudget(cashLocal: number, targetCashLocal: number): number {
  const cash = Math.max(0, Number.isFinite(cashLocal) ? cashLocal : 0);
  const target = Math.max(0, Number.isFinite(targetCashLocal) ? targetCashLocal : 0);
  // The calibrated target is a long-run liquidity goal. When the pool is below
  // it, reserving a fraction of that unattainable target makes every pending
  // placement wait forever. Reserve against the cash we actually have instead.
  const attainableTarget = Math.min(cash, target);
  return (
    Math.max(0, cash - attainableTarget * EQUITY_PENDING_RESERVE_SHARE) *
    EQUITY_PENDING_CASH_SHARE_PER_TURN
  );
}

export interface PreparedEquityPlacement {
  poolActive: boolean;
  currency: CurrencyCode;
  requestedShares: number;
  placedShares: number;
  unsoldShares: number;
  paidLocal: number;
  /** Set only while gameConfig.equityCashoutLimitsStage is on. */
  cashoutLimits?: LoadedPrimaryPlacementLimits;
}

export interface PlannedEquityPlacement {
  poolActive: boolean;
  currency: CurrencyCode;
  requestedShares: number;
  placedShares: number;
  unsoldShares: number;
  plannedGrossLocal: number;
  /** Set only while gameConfig.equityCashoutLimitsStage is on. */
  cashoutLimits?: LoadedPrimaryPlacementLimits;
}

type PrimaryIssuer = Pick<Corporation, "countryId" | "liquidCurrencyCode"> &
  Partial<Pick<Corporation, "totalShares" | "_id">>;

export interface PrimaryPlacementOptions {
  /** Turn for the placement window; read from game state when absent. */
  turn?: number;
}

/** Price the pool pays per share: the asking price, or the cashout cap when lower. */
export function placementPricePerShare(
  placement: Pick<PlannedEquityPlacement, "cashoutLimits">,
  askingPriceLocal: number
): number {
  return placement.cashoutLimits ? placement.cashoutLimits.price : askingPriceLocal;
}

/** Record a filled placement against the company's rolling window when the limits are on. */
export async function recordCappedPrimaryPlacement(
  db: Db,
  corporationId: Corporation["_id"],
  placement: Pick<PreparedEquityPlacement, "cashoutLimits" | "paidLocal">
): Promise<void> {
  if (!placement.cashoutLimits) return;
  await recordPrimaryPoolPlacement(
    db,
    corporationId,
    placement.cashoutLimits.turn,
    placement.paidLocal
  );
}

/** Read-only placement quote used when a journal will own the actual debit. */
export async function planEquityPrimaryPlacement(
  db: Db,
  corporation: PrimaryIssuer,
  requestedShares: number,
  askingPricePerShareLocal: number,
  options?: PrimaryPlacementOptions
): Promise<PlannedEquityPlacement> {
  const requested = wholeShares(requestedShares);
  const currency = equityPoolCurrency(corporation);
  const pool = await readEquityPool(db, currency);
  if (!pool) {
    return {
      poolActive: false,
      currency,
      requestedShares: requested,
      placedShares: requested,
      unsoldShares: 0,
      plannedGrossLocal: 0,
    };
  }
  // Equity cashout limits: the pool pays no more than the capped price, and no
  // more in total over the window than the company's book equity.
  const cashoutLimits = await loadPrimaryPlacementLimits(
    db,
    corporation._id,
    askingPricePerShareLocal,
    options?.turn
  );
  const pricePerShareLocal = cashoutLimits ? cashoutLimits.price : askingPricePerShareLocal;
  const pacingCapShares = primaryPlaceCapShares({
    totalShares: corporation.totalShares ?? 0,
    pricePerShareLocal,
    localPerAnchor: await getCorpFxRate(db, corporation),
  });
  const plan = planEquityUnderwriting({
    requestedShares: requested,
    poolCashLocal: pool.cashLocal,
    poolM2Local: pool.m2Local,
    poolLiquidityTargetLocal:
      pool.poolAccountingVersion !== undefined && pool.poolAccountingVersion > 1
        ? pool.targetCashLocal
        : undefined,
    pricePerShareLocal,
    maxPlacedShares: cashoutLimits
      ? Math.min(pacingCapShares, cashoutLimits.maxShares)
      : pacingCapShares,
  });
  return {
    poolActive: true,
    currency,
    requestedShares: requested,
    placedShares: plan.placedShares,
    unsoldShares: plan.unsoldShares,
    plannedGrossLocal: Math.round(plan.placedShares * pricePerShareLocal * 100) / 100,
    ...(cashoutLimits ? { cashoutLimits } : {}),
  };
}

/** Reserve real pool cash before a caller atomically creates primary float. */
export async function prepareEquityPrimaryPlacement(
  db: Db,
  corporation: PrimaryIssuer,
  requestedShares: number,
  pricePerShareLocal: number,
  now: Date,
  options?: PrimaryPlacementOptions
): Promise<PreparedEquityPlacement> {
  const plan = await planEquityPrimaryPlacement(
    db,
    corporation,
    requestedShares,
    pricePerShareLocal,
    options
  );
  const limits = plan.cashoutLimits ? { cashoutLimits: plan.cashoutLimits } : {};
  if (!plan.poolActive) {
    return {
      poolActive: false,
      currency: plan.currency,
      requestedShares: plan.requestedShares,
      placedShares: plan.placedShares,
      unsoldShares: 0,
      paidLocal: 0,
    };
  }
  if (plan.placedShares <= 0) {
    return {
      poolActive: true,
      currency: plan.currency,
      requestedShares: plan.requestedShares,
      placedShares: 0,
      unsoldShares: plan.requestedShares,
      paidLocal: 0,
      ...limits,
    };
  }
  const debit = await debitEquityPoolGated(
    db,
    plan.currency,
    plan.plannedGrossLocal,
    "issuanceOut",
    now
  );
  return {
    poolActive: true,
    currency: plan.currency,
    requestedShares: plan.requestedShares,
    placedShares: debit.ok ? plan.placedShares : 0,
    unsoldShares: debit.ok ? plan.unsoldShares : plan.requestedShares,
    paidLocal: debit.ok ? plan.plannedGrossLocal : 0,
    ...limits,
  };
}

export async function refundPreparedEquityPlacement(
  db: Db,
  placement: PreparedEquityPlacement,
  now: Date
): Promise<void> {
  if (!placement.poolActive || placement.paidLocal <= 0) return;
  await refundEquityPoolDebit(db, placement.currency, placement.paidLocal, "issuanceOut", now);
}

/** Place approved unsold equity gradually without consuming the pool's bid reserve. */
export async function placePendingShareIssuances(
  db: Db,
  turn: number,
  now: Date
): Promise<{ corporationsTouched: number; sharesPlaced: number; paidLocal: number }> {
  const corporations = await corporationsCollection(db)
    .find(
      { "pendingShareIssuance.remainingShares": { $gt: 0 }, isPrivate: { $ne: true } },
      { projection: SETTLEMENT_HISTORY_EXCLUDED }
    )
    .sort({ "pendingShareIssuance.createdAtTurn": 1 })
    .toArray();
  // Shares placed while a privatization vote is open were never counted in the
  // CEO's buyout reserve but would be paid out at resolve.
  const openVoteCorpIds = new Set(
    (
      await corporationPrivatizationVotesCollection(db)
        .find({ status: "open" }, { projection: { corporationId: 1 } })
        .toArray()
    ).map((v) => v.corporationId.toHexString())
  );
  const result = { corporationsTouched: 0, sharesPlaced: 0, paidLocal: 0 };
  const budgetByCurrency = new Map<CurrencyCode, number>();
  const bankIds = [
    ...new Map(
      corporations
        .map((corporation) => corporation.pendingShareIssuance?.underwriting)
        .filter((offer) => offer?.instrumentId)
        .map((offer) => [offer!.bankCorporationId.toHexString(), offer!.bankCorporationId])
    ).values(),
  ];
  const banks =
    bankIds.length > 0
      ? await corporationsCollection(db)
          .find(
            { _id: { $in: bankIds } },
            {
              projection: {
                _id: 1,
                name: 1,
                countryId: 1,
                liquidCurrencyCode: 1,
                bankCharter: 1,
              },
            }
          )
          .toArray()
      : [];
  const bankById = new Map(banks.map((bank) => [bank._id.toHexString(), bank]));
  // Equity cashout limits: one batched balance-sheet read for every pending issuer.
  const cashoutBasisById =
    corporations.length > 0 && equityCashoutLimitsOn(await loadEquityCashoutLimitsStage(db))
      ? await loadCorpBookBasisById(
          db,
          corporations.map((corporation) => corporation._id)
        )
      : null;

  for (const corporation of corporations) {
    if (openVoteCorpIds.has(corporation._id.toHexString())) continue;
    const pending = corporation.pendingShareIssuance;
    if (!pending || pending.remainingShares <= 0) continue;
    // Upfront IPO shares already sit in the float, so the pool can only buy
    // what the float still holds. A remainder above it would be paid for
    // shares that do not exist.
    const placeableShares =
      pending.issuedUpfront && pending.source === "ipo"
        ? wholeShares(unplacedIpoShares(corporation))
        : wholeShares(pending.remainingShares);
    if (placeableShares <= 0) continue;
    const currency = equityPoolCurrency(corporation);
    if (!budgetByCurrency.has(currency)) {
      const pool = await readEquityPool(db, currency);
      budgetByCurrency.set(
        currency,
        pool ? pendingEquityPlacementBudget(pool.cashLocal, pool.targetCashLocal) : 0
      );
    }
    let budget = budgetByCurrency.get(currency) ?? 0;
    if (budget <= 0) continue;
    const quote = await loadEquityQuote(db, corporation);
    // Match the bond pool's unsold-placement rail: deferred primary inventory
    // places at the dealer ask, with the same finite cash and reserve limits.
    const cashoutBasis = cashoutBasisById?.get(corporation._id.toHexString());
    const cashoutLimits = cashoutBasis
      ? primaryPlacementLimitsFromBasis(cashoutBasis, quote.askPriceLocal, turn)
      : null;
    const price = cashoutLimits ? cashoutLimits.price : quote.askPriceLocal;
    if (!(price > 0)) continue;
    if (cashoutLimits && cashoutLimits.maxShares <= 0) continue;
    const perTurnCap = Math.max(
      1,
      Math.min(
        Math.floor(pending.requestedShares * EQUITY_PENDING_PLACEMENT_SHARE_PER_TURN),
        primaryPlaceCapShares({
          totalShares: corporation.totalShares ?? 0,
          pricePerShareLocal: price,
          localPerAnchor: await getCorpFxRate(db, corporation),
        }),
        cashoutLimits ? cashoutLimits.maxShares : Number.MAX_SAFE_INTEGER
      )
    );
    const pacedShares = Math.min(placeableShares, perTurnCap, Math.floor(budget / price));
    // A thin pool budget below the price of one share would pace this
    // remainder at zero shares per turn forever, while the issuance guards
    // keep rejecting every new share proposal as "awaiting market placement".
    // Guarantee one share of progress whenever the pool has any placement
    // budget; the gated debit below still refuses when pool cash cannot cover
    // that share, so pool solvency is unchanged.
    const shares = pacedShares > 0 || budget <= 0 ? pacedShares : Math.min(1, placeableShares);
    if (shares <= 0) continue;
    const paidLocal = Math.round(shares * price * 100) / 100;
    const offer = pending.underwriting;
    const underwritingBank = offer?.instrumentId
      ? bankById.get(offer.bankCorporationId.toHexString())
      : undefined;
    if (offer && !underwritingBank) continue;
    const feeLocal = offer ? Math.round(paidLocal * offer.feeRate * 100) / 100 : 0;
    const issuerNetLocal = paidLocal - feeLocal;
    const publication = [
      {
        $set: {
          ...(pending.issuedUpfront
            ? {}
            : { totalShares: { $add: [{ $ifNull: ["$totalShares", 0] }, shares] } }),
          ...(pending.issuedUpfront
            ? {}
            : { publicFloat: { $add: [{ $ifNull: ["$publicFloat", 0] }, shares] } }),
          ...(!offer
            ? {
                liquidCapital: { $add: [{ $ifNull: ["$liquidCapital", 0] }, paidLocal] },
              }
            : {}),
          shareIssuanceProceeds: {
            $add: [{ $ifNull: ["$shareIssuanceProceeds", 0] }, issuerNetLocal],
          },
          ...(pending.issuedUpfront
            ? {}
            : {
                sharePrice: {
                  $round: [
                    {
                      $multiply: [
                        { $ifNull: ["$sharePrice", 0] },
                        issuanceDilutionFactorExpr(shares),
                      ],
                    },
                    4,
                  ],
                },
              }),
          ...(pending.issuedUpfront
            ? {}
            : {
                fundamentalSharePrice: {
                  $round: [
                    {
                      $multiply: [
                        { $ifNull: ["$fundamentalSharePrice", { $ifNull: ["$sharePrice", 0] }] },
                        issuanceDilutionFactorExpr(shares),
                      ],
                    },
                    4,
                  ],
                },
              }),
          pendingShareIssuance: {
            $cond: [
              { $lte: ["$pendingShareIssuance.remainingShares", shares] },
              "$$REMOVE",
              {
                $mergeObjects: [
                  "$pendingShareIssuance",
                  {
                    remainingShares: {
                      $subtract: ["$pendingShareIssuance.remainingShares", shares],
                    },
                  },
                ],
              },
            ],
          },
          updatedAt: now,
        },
      },
    ];
    const settlement = await withAtomicResult(db, (db) =>
      withTurnValueSettlement(
        db,
        "pending-equity-placement",
        turn,
        async (db) => {
          if (offer && underwritingBank && offer.instrumentId) {
            const settlement = await settlePrimaryUnderwritingFill(db, {
              bank: underwritingBank,
              issuer: corporation,
              issuerCurrencyCode: currency,
              offer,
              instrumentId: offer.instrumentId,
              grossPlacedLocal: paidLocal,
              turn,
              now,
              poolCollection: EQUITY_MARKET_POOLS_COLLECTION,
              instrumentProjection: {
                collection: "corporations",
                filter: {
                  _id: corporation._id,
                  "pendingShareIssuance.remainingShares": { $gte: shares },
                },
                pipelineUpdate: publication,
                note: "Publish the filled share tranche after its cash and underwriting fee settle",
              },
            });
            if (settlement.status !== "applied" && settlement.status !== "replayed")
              return { ok: false, sharesPlaced: 0, paidLocal: 0 };
          } else {
            const debit = await debitEquityPoolGated(db, currency, paidLocal, "issuanceOut", now);
            if (!debit.ok) return { ok: false, sharesPlaced: 0, paidLocal: 0 };
            const update = await corporationsCollection(db).updateOne(
              { _id: corporation._id, pendingShareIssuance: pending, isPrivate: { $ne: true } },
              publication
            );
            if (update.modifiedCount === 0) {
              await refundEquityPoolDebit(db, currency, paidLocal, "issuanceOut", now);
              return { ok: false, sharesPlaced: 0, paidLocal: 0 };
            }
          }
          if (cashoutLimits) await recordPrimaryPoolPlacement(db, corporation._id, turn, paidLocal);
          const fxRate = await getCorpFxRate(db, corporation);
          await recordShareTrade(db, {
            corporationId: corporation._id,
            kind: "issuance",
            turn,
            shares,
            pricePerShareAnchor: corpLiquidCapitalToAnchor(price, corporation, fxRate),
            from: null,
            to: null,
            corpCurrencyCode: corporation.liquidCurrencyCode,
            note: `Equity market pool placed ${shares.toLocaleString("en-US")} approved shares`,
          });
          await emitTx(db, {
            type: "ipo_proceeds",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: corporation._id,
            subjectName: corporation.name,
            amount: issuerNetLocal,
            currencyCode: currency,
            meta: {
              sharesPlaced: shares,
              sharesPending: pending.remainingShares - shares,
              counterparty: "equity_market_pool",
              deferredPlacement: true,
              ...(offer ? { grossPlacedLocal: paidLocal, underwritingFeeLocal: feeLocal } : {}),
            },
          });
          return { ok: true, sharesPlaced: shares, paidLocal };
        },
        { sourceKey: `${corporation._id.toHexString()}:${turn}` }
      )
    );
    if (!settlement.ok) continue;
    budget -= settlement.paidLocal;
    budgetByCurrency.set(currency, budget);
    result.corporationsTouched++;
    result.sharesPlaced += settlement.sharesPlaced;
    result.paidLocal += settlement.paidLocal;
  }
  return result;
}
