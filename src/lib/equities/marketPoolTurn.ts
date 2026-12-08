/** Per-turn sizing and savings flow for finite equity market pools. */

import { calibratedPoolTarget } from "@/lib/moneySupply/rules/poolTarget";
import { runInLanes } from "@/lib/turn/settlementLanes";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { EquityMarketPool } from "@/lib/db/types/equityMarketPool";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { debitEquityPoolGated, EQUITY_POOL_M2_SHARE } from "./marketPool";
import { poolConservationResidual } from "./poolConservation";
import { latestMoneySupplyByCurrency } from "@/lib/bonds/marketPoolTurn";
import { equityMarketPoolsCollection } from "@/lib/db/repositories/equityMarketPools";

const EQUITY_POOL_SWEEP_TRIGGER_MULTIPLE = 2;
const EQUITY_POOL_SWEEP_TO_MULTIPLE = 1.5;

/**
 * Per-turn cash move for an equity market pool. SWEEP ONLY.
 *
 * ─── WHY THE INFLOW IS GONE ─────────────────────────────────────────────────
 * This used to credit `(target - cash) x EQUITY_POOL_INFLOW_RATE` (2%) whenever
 * a pool sat below its M2-derived target. That credit had no funding source and
 * no counterparty: it was money creation, and because it was conditional on
 * `cash < target` it re-armed every time players drained a pool by selling into
 * it. By turn 695 the USD pool had minted 21.99B against 3.77B of real player
 * purchases — 5.8x — and was still minting ~230.5M per turn. It was the
 * mechanism that converted an inflated share price into spendable cash.
 *
 * A pool is now strictly a finite book: it can pay out only what it was seeded
 * with plus what it actually took in. Nothing else changes, because the refusal
 * path already existed — `debitEquityPoolGated` matches on
 * `cashLocal >= amount` and returns `{ ok: false }`, and `settleFloatSellDebit`
 * already propagates that to a player-facing "use the peer order book" message.
 *
 * The SWEEP is retained. Removing excess cash is a sink, not a mint, and it is
 * ledgered as `sweepOut`, so `poolConservationResidual` still balances.
 */
export function planEquityPoolCashMove(input: { cashLocal: number; targetCashLocal: number }): {
  sweep: number;
} {
  const target = Number.isFinite(input.targetCashLocal) ? Math.max(0, input.targetCashLocal) : 0;
  const cash = Number.isFinite(input.cashLocal) ? Math.max(0, input.cashLocal) : 0;
  if (target <= 0) return { sweep: 0 };
  if (cash > target * EQUITY_POOL_SWEEP_TRIGGER_MULTIPLE) {
    return {
      sweep: Math.round((cash - target * EQUITY_POOL_SWEEP_TO_MULTIPLE) * 100) / 100,
    };
  }
  return { sweep: 0 };
}

export async function processEquityMarketPoolTurn(
  db: Db,
  turn: number,
  now: Date
): Promise<{
  poolsProcessed: number;
  activeCurrencies: CurrencyCode[];
  sweptLocalByCurrency: Record<string, number>;
}> {
  const poolCollection = equityMarketPoolsCollection<EquityMarketPool>(db);
  const pools = await poolCollection
    .find(
      {},
      {
        projection: {
          cashLocal: 1,
          cashRemainderLocal: 1,
          targetCashLocal: 1,
          m2Local: 1,
          poolAccountingVersion: 1,
          seedLocal: 1,
          lifetime: 1,
        },
      }
    )
    .toArray();
  const result = {
    poolsProcessed: pools.length,
    activeCurrencies: pools.map((pool) => pool._id),
    sweptLocalByCurrency: {} as Record<string, number>,
  };
  if (pools.length === 0) return result;

  const latestByCurrency = await latestMoneySupplyByCurrency(db, result.activeCurrencies, turn);
  const updates: AnyBulkWriteOperation<EquityMarketPool>[] = [];
  const sweeps: { currency: CurrencyCode; amount: number }[] = [];
  for (const pool of pools) {
    const snapshot = latestByCurrency.get(pool._id);
    const calibration = calibratedPoolTarget({
      previousLiquidityTarget: pool.targetCashLocal,
      previousM2: pool.m2Local,
      previousVersion: pool.poolAccountingVersion,
      latestM2: snapshot?.m2,
      latestVersion: snapshot?.accountingVersion,
      share: EQUITY_POOL_M2_SHARE,
    });
    const targetCashLocal = calibration.liquidityTargetLocal;
    const move = planEquityPoolCashMove({ cashLocal: pool.cashLocal, targetCashLocal });
    if (move.sweep > 0) sweeps.push({ currency: pool._id, amount: move.sweep });

    const residual = poolConservationResidual(pool);
    if (Number.isFinite(residual) && residual > 1) {
      console.warn(
        `[equityPool] conservation breach on ${pool._id}: holds ${residual.toFixed(2)} ` +
          `more than seed + inflows - outflows`
      );
    }
    updates.push({
      updateOne: {
        filter: { _id: pool._id },
        update: {
          $set: {
            targetCashLocal,
            lastTurn: turn,
            updatedAt: now,
            ...(calibration.m2Local !== undefined
              ? {
                  m2Local: calibration.m2Local,
                  poolAccountingVersion: calibration.poolAccountingVersion,
                }
              : {}),
          },
        },
      },
    });
  }

  const debited = new Set<CurrencyCode>();
  await runInLanes(sweeps, 16, async ({ currency, amount }) => {
    const debit = await debitEquityPoolGated(db, currency, amount, "sweepOut", now);
    if (debit.ok) debited.add(currency);
  });
  await poolCollection.bulkWrite(updates, { ordered: false });
  for (const { currency, amount } of sweeps) {
    if (debited.has(currency)) result.sweptLocalByCurrency[currency] = amount;
  }
  return result;
}
