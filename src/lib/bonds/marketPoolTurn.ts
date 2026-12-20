/**
 * Per-turn upkeep for the bond market pools.
 *
 * 1. Re-size each pool's target to a share of its currency's latest broad
 *    money, so the pool scales with the economy it sits in.
 * 2. Sweep cash back out when the pool has hoarded far past the target. When
 *    `bondPoolDepositAllocationEnabled` is off, there is no inflow toward the
 *    target: a pool holds only what it took in, and sweeps go to `sweepOut`.
 *    When enabled, pools scale with M2 via conserved two-way transfers paired
 *    with same-currency `centralBanks.externalBroadMoney`, keeping broad money
 *    and shadow-ledger drift at zero.
 * 3. Refresh the pool's appetite for each sovereign issuer in its currency
 *    from the sovereign-default demand model, so quotes on a distressed
 *    sovereign are thinner than on a strong one.
 *
 * Runs at the top of the bond turn, before any coupon or trade.
 */

import { calibratedPoolTarget, poolLiquidityAllocation } from "@/lib/moneySupply/rules/poolTarget";
import { homeCurrency } from "@/lib/moneySupply/rules/assemble";
import type { FundedTreasuries } from "./rules/sovereignCash";
import {
  netBondPoolDepositAllocation,
  planBondPoolDepositAllocation,
  planBondPoolDepositReturn,
  resolveBondPoolLiquidityTarget,
  type DepositBankBalance,
  type DepositBankMove,
} from "./rules/depositAllocation";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { decodeBondSnapshots } from "@/lib/db/sectorSnapshot";
import type { BondMarketPool } from "@/lib/db/types/bondMarketPool";
import type { CentralBank } from "@/lib/db/types/centralBank";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { BOND_POOL_M2_SHARE, debitBondPoolGated } from "@/lib/bonds/marketPool";
import { loadCountrySovereignSnapshots } from "@/lib/sovereignDefault/snapshotLoader";
import { computeMarketDemand } from "@/lib/sovereignDefault/marketDemand";
import {
  loadBondPoolLedgerContext,
  withBondPoolLedgerBatch,
  witnessBondPoolDepositTransfer,
  type BondPoolLedgerContext,
} from "./marketPoolLedger";
import { SOVEREIGN_ISSUANCE_INTERVAL_TURNS } from "@/lib/bonds/sovereign";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { moneySupplySnapshotsCollection } from "@/lib/db/repositories/moneySupplySnapshots";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";

/** Cash above this multiple of target triggers a sweep... */
export const BOND_POOL_SWEEP_TRIGGER_MULTIPLE = 2;
/** ...down to this multiple. */
export const BOND_POOL_SWEEP_TO_MULTIPLE = 1.5;

export interface BondMarketPoolTurnResult {
  poolsProcessed: number;
  sweptLocalByCurrency: Record<string, number>;
  allocatedFromDepositsByCurrency?: Record<string, number>;
  returnedToDepositsByCurrency?: Record<string, number>;
  appetitesRefreshed: number;
}

export interface BondMarketPoolTurnOptions {
  depositAllocationEnabled?: boolean;
  preset?: string;
}

class DepositAllocationGuardMiss extends Error {}

interface StagedDepositTransfer {
  currency: CurrencyCode;
  direction: "allocate" | "return";
  amountLocal: number;
  bankMoves: DepositBankMove[];
}

async function applyDepositTransfers(
  db: Db,
  transfers: readonly StagedDepositTransfer[],
  turn: number,
  now: Date
): Promise<boolean> {
  if (transfers.length === 0) return true;
  const allocations = transfers.filter((t) => t.direction === "allocate");
  const returns = transfers.filter((t) => t.direction === "return");
  const buildBankOps = (
    rows: readonly StagedDepositTransfer[]
  ): AnyBulkWriteOperation<CentralBank>[] =>
    rows.flatMap((transfer) =>
      transfer.bankMoves.map((move) =>
        transfer.direction === "allocate"
          ? {
              updateOne: {
                filter: { _id: move.bankId, externalBroadMoney: { $gte: move.amountLocal } },
                update: {
                  $inc: { externalBroadMoney: -move.amountLocal },
                  $set: { updatedAt: now },
                },
              },
            }
          : {
              updateOne: {
                filter: { _id: move.bankId },
                update: {
                  $inc: { externalBroadMoney: move.amountLocal },
                  $set: { updatedAt: now },
                },
              },
            }
      )
    );
  const buildPoolOps = (
    rows: readonly StagedDepositTransfer[]
  ): AnyBulkWriteOperation<BondMarketPool>[] =>
    rows.map((transfer) =>
      transfer.direction === "allocate"
        ? {
            updateOne: {
              filter: { _id: transfer.currency, lastDepositAllocationTurn: { $ne: turn } },
              update: {
                $inc: {
                  cashLocal: transfer.amountLocal,
                  "lifetime.depositAllocationIn": transfer.amountLocal,
                },
                $set: { lastDepositAllocationTurn: turn, updatedAt: now },
              },
            },
          }
        : {
            updateOne: {
              filter: {
                _id: transfer.currency,
                cashLocal: { $gte: transfer.amountLocal },
                lastDepositAllocationTurn: { $ne: turn },
              },
              update: {
                $inc: {
                  cashLocal: -transfer.amountLocal,
                  "lifetime.depositReturnOut": transfer.amountLocal,
                },
                $set: { lastDepositAllocationTurn: turn, updatedAt: now },
              },
            },
          }
    );

  if (!boundSession(db) && typeof db.client?.startSession === "function") {
    const bankOps = buildBankOps(transfers);
    const poolOps = buildPoolOps(transfers);
    try {
      await withSessionDb(db, async (tx) => {
        const bankRes = await centralBanksCollection<CentralBank>(tx).bulkWrite(bankOps, {
          ordered: false,
        });
        const poolRes = await bondMarketPoolsCollection<BondMarketPool>(tx).bulkWrite(poolOps, {
          ordered: false,
        });
        if (bankRes.matchedCount !== bankOps.length || poolRes.matchedCount !== poolOps.length) {
          throw new DepositAllocationGuardMiss();
        }
      });
      return true;
    } catch (error) {
      if (error instanceof DepositAllocationGuardMiss) return false;
      throw error;
    }
  }

  let applied = true;
  if (allocations.length > 0) {
    const bankOps = buildBankOps(allocations);
    const poolOps = buildPoolOps(allocations);
    const bankRes = await centralBanksCollection<CentralBank>(db).bulkWrite(bankOps, {
      ordered: false,
    });
    if (bankRes.matchedCount === bankOps.length) {
      await bondMarketPoolsCollection<BondMarketPool>(db).bulkWrite(poolOps, { ordered: false });
    } else {
      applied = false;
    }
  }
  if (returns.length > 0) {
    const poolOps = buildPoolOps(returns);
    const bankOps = buildBankOps(returns);
    const poolRes = await bondMarketPoolsCollection<BondMarketPool>(db).bulkWrite(poolOps, {
      ordered: false,
    });
    if (poolRes.matchedCount === poolOps.length) {
      await centralBanksCollection<CentralBank>(db).bulkWrite(bankOps, { ordered: false });
    } else {
      applied = false;
    }
  }
  return applied;
}

/** Per-turn cash move for a bond market pool: sweep only, never an inflow. */
export function planPoolCashMoves(input: { cashLocal: number; targetCashLocal: number }): {
  sweep: number;
} {
  const target =
    Number.isFinite(input.targetCashLocal) && input.targetCashLocal > 0 ? input.targetCashLocal : 0;
  const cash = Number.isFinite(input.cashLocal) && input.cashLocal > 0 ? input.cashLocal : 0;
  if (target <= 0 || cash <= target * BOND_POOL_SWEEP_TRIGGER_MULTIPLE) return { sweep: 0 };
  return { sweep: Math.round((cash - target * BOND_POOL_SWEEP_TO_MULTIPLE) * 100) / 100 };
}

export function countriesForCurrency(currency: CurrencyCode): CountryId[] {
  return (Object.entries(COUNTRY_CURRENCY_MAP) as Array<[CountryId, CurrencyCode]>)
    .filter(([, code]) => code === currency)
    .map(([countryId]) => countryId);
}

/** Face of live sovereign paper in `currency` maturing within the next issuance interval. */
export async function sovereignFaceMaturingSoon(
  db: Db,
  currency: CurrencyCode,
  turn: number
): Promise<number> {
  const rows = await bondsCollection<{ totalIssued?: number }>(db)
    .find(
      {
        issuerType: "sovereign",
        currencyCode: currency,
        matured: false,
        defaulted: false,
        maturityTurn: { $gte: turn, $lt: turn + SOVEREIGN_ISSUANCE_INTERVAL_TURNS },
      },
      { projection: { totalIssued: 1 } }
    )
    .toArray();
  return rows.reduce((sum, row) => sum + Math.max(0, row.totalIssued ?? 0), 0);
}

/**
 * The latest snapshot for every requested currency in one read instead of one
 * sorted probe per pool.
 */
export async function latestMoneySupplyByCurrency(
  db: Db,
  currencies: readonly CurrencyCode[],
  turn?: number
): Promise<Map<string, { m2?: number; turn: number; accountingVersion?: number }>> {
  if (currencies.length === 0) return new Map();
  const requested = [...new Set(currencies)];
  const previous = Number.isSafeInteger(turn)
    ? await moneySupplySnapshotsCollection<{
        currencyCode: string;
        m2?: number;
        turn: number;
        accountingVersion?: number;
      }>(db)
        .find(
          { currencyCode: { $in: requested }, turn: { $in: [turn!, turn! - 1] } },
          { projection: { currencyCode: 1, m2: 1, turn: 1, accountingVersion: 1 } }
        )
        .toArray()
    : [];
  const found = new Map<
    string,
    { currencyCode?: string; m2?: number; turn: number; accountingVersion?: number }
  >();
  for (const row of previous) {
    const existing = found.get(row.currencyCode);
    if (!existing || row.turn > existing.turn) {
      found.set(row.currencyCode, row);
    }
  }
  const missing = requested.filter((currency) => !found.has(currency));
  if (missing.length === 0) return found;
  const rows = await moneySupplySnapshotsCollection<{
    currencyCode: string;
    m2?: number;
    turn: number;
    accountingVersion?: number;
  }>(db)
    .aggregate<{ _id: string; m2?: number; turn: number; accountingVersion?: number }>([
      { $match: { currencyCode: { $in: missing } } },
      { $sort: { currencyCode: 1, turn: -1 } },
      {
        $group: {
          _id: "$currencyCode",
          m2: { $first: "$m2" },
          turn: { $first: "$turn" },
          accountingVersion: { $first: "$accountingVersion" },
        },
      },
    ])
    .toArray();
  for (const row of rows) {
    found.set(row._id, {
      currencyCode: row._id,
      m2: row.m2,
      turn: row.turn,
      accountingVersion: row.accountingVersion,
    });
  }
  return found;
}

export async function processBondMarketPoolTurn(
  db: Db,
  turn: number,
  now: Date,
  ledgerContext?: BondPoolLedgerContext | null,
  accounting?: FundedTreasuries,
  options?: BondMarketPoolTurnOptions
): Promise<BondMarketPoolTurnResult> {
  const pools = await bondMarketPoolsCollection<BondMarketPool>(db).find({}).toArray();
  const result: BondMarketPoolTurnResult = {
    poolsProcessed: 0,
    sweptLocalByCurrency: {},
    appetitesRefreshed: 0,
  };
  if (pools.length === 0) return result;

  const countriesByPool = pools.map((pool) => countriesForCurrency(pool._id));
  const activeBondsPromise = bondsCollection(db)
    .find<Buffer>(
      { issuerType: "sovereign", matured: false, defaulted: false },
      {
        batchSize: 4_000,
        raw: true,
        projection: {
          countryId: 1,
          currencyCode: 1,
          maturityTurn: 1,
          totalIssued: 1,
          "holders.corporationId": 1,
          "holders.units": 1,
        },
      }
    )
    .toArray()
    .then(decodeBondSnapshots);
  const configPromise =
    options?.depositAllocationEnabled === undefined
      ? gameConfigCollection<{ _id: string; bondPoolDepositAllocationEnabled?: boolean }>(
          db
        ).findOne({ _id: "default" }, { projection: { bondPoolDepositAllocationEnabled: 1 } })
      : Promise.resolve(null);
  const [context, latestByCurrency, activeBonds, snapshotByCountry, configDoc] = await Promise.all([
    ledgerContext === undefined ? loadBondPoolLedgerContext(db, turn) : ledgerContext,
    latestMoneySupplyByCurrency(
      db,
      pools.map((pool) => pool._id),
      turn
    ),
    activeBondsPromise,
    loadCountrySovereignSnapshots(
      db,
      countriesByPool.flat(),
      turn,
      undefined,
      activeBondsPromise,
      accounting
    ),
    configPromise,
  ]);
  const depositAllocationEnabled =
    options?.depositAllocationEnabled ?? configDoc?.bondPoolDepositAllocationEnabled === true;

  const banksByCurrency = new Map<CurrencyCode, DepositBankBalance[]>();
  if (depositAllocationEnabled) {
    const [bankRows, stateDoc] = await Promise.all([
      centralBanksCollection<{ _id: string; countryId: CountryId; externalBroadMoney?: number }>(db)
        .find({}, { projection: { _id: 1, countryId: 1, externalBroadMoney: 1 } })
        .toArray(),
      options?.preset === undefined
        ? gameStateCollection<{ _id: string; preset?: string }>(db).findOne(
            { _id: "current" },
            { projection: { preset: 1 } }
          )
        : Promise.resolve(null),
    ]);
    const preset = options?.preset ?? stateDoc?.preset ?? DEFAULT_SEED_PRESET;
    for (const bank of bankRows) {
      if (!bank.countryId) continue;
      const currency = homeCurrency(bank.countryId, preset);
      const list = banksByCurrency.get(currency) ?? [];
      list.push({
        id: String(bank._id),
        balanceLocal: Math.max(0, bank.externalBroadMoney ?? 0),
      });
      banksByCurrency.set(currency, list);
    }
  }
  const rolloverByCurrency = new Map<string, number>();
  const rolloverEnd = turn + SOVEREIGN_ISSUANCE_INTERVAL_TURNS;
  for (const { currencyCode, maturityTurn, totalIssued } of activeBonds) {
    if (
      !currencyCode ||
      typeof maturityTurn !== "number" ||
      !(maturityTurn >= turn && maturityTurn < rolloverEnd)
    )
      continue;
    const face = typeof totalIssued === "number" && totalIssued > 0 ? totalIssued : 0;
    rolloverByCurrency.set(currencyCode, (rolloverByCurrency.get(currencyCode) ?? 0) + face);
  }

  return withBondPoolLedgerBatch(db, context, async (batch) => {
    const metadataOps: AnyBulkWriteOperation<BondMarketPool>[] = [];
    const pendingSweeps: Array<{ currency: CurrencyCode; amount: number }> = [];
    const stagedDeposits: StagedDepositTransfer[] = [];
    for (const [index, pool] of pools.entries()) {
      const currency = pool._id;
      const latest = latestByCurrency.get(currency);
      const rolloverLocal = rolloverByCurrency.get(currency) ?? 0;
      const m2 = latest?.m2;
      const calibration = calibratedPoolTarget({
        previousLiquidityTarget: poolLiquidityAllocation({
          calibratedTarget: pool.liquidityTargetLocal,
          m2Local: pool.m2Local,
          share: BOND_POOL_M2_SHARE,
          fallback: pool.targetCashLocal,
        }),
        previousM2: pool.m2Local,
        previousVersion: pool.poolAccountingVersion,
        latestM2: m2,
        latestVersion: latest?.accountingVersion,
        share: BOND_POOL_M2_SHARE,
      });
      const effectiveM2 = m2 ?? pool.m2Local;
      const liquidityTarget = resolveBondPoolLiquidityTarget({
        calibratedTargetLocal: calibration.liquidityTargetLocal,
        latestM2Local: effectiveM2,
        depositAllocationEnabled,
      });
      const targetCashLocal = Math.round(Math.max(liquidityTarget, rolloverLocal) * 100) / 100;

      const moves = planPoolCashMoves({ cashLocal: pool.cashLocal, targetCashLocal });
      const currencyBanks = banksByCurrency.get(currency) ?? [];
      if (moves.sweep > 0) {
        let residualSweep = moves.sweep;
        if (depositAllocationEnabled && pool.lastDepositAllocationTurn !== turn) {
          const ret = planBondPoolDepositReturn({
            sweepLocal: moves.sweep,
            netDepositAllocationLocal: netBondPoolDepositAllocation(pool.lifetime),
            targets: currencyBanks,
          });
          if (ret.depositReturnLocal > 0) {
            stagedDeposits.push({
              currency,
              direction: "return",
              amountLocal: ret.depositReturnLocal,
              bankMoves: ret.bankMoves,
            });
            residualSweep = ret.residualSweepLocal;
          }
        }
        if (residualSweep > 0) {
          pendingSweeps.push({ currency, amount: residualSweep });
        }
      } else if (
        depositAllocationEnabled &&
        pool.lastDepositAllocationTurn !== turn &&
        effectiveM2 &&
        effectiveM2 > 0
      ) {
        const allocation = planBondPoolDepositAllocation({
          cashLocal: pool.cashLocal,
          liquidityTargetLocal: liquidityTarget,
          m2Local: effectiveM2,
          netDepositAllocationLocal: netBondPoolDepositAllocation(pool.lifetime),
          sources: currencyBanks,
        });
        if (allocation.totalLocal > 0) {
          stagedDeposits.push({
            currency,
            direction: "allocate",
            amountLocal: allocation.totalLocal,
            bankMoves: allocation.bankMoves,
          });
        }
      }

      const appetiteByCountry: Partial<Record<CountryId, number>> = {};
      for (const countryId of countriesByPool[index]!) {
        const snapshot = snapshotByCountry.get(countryId);
        if (!snapshot) continue;
        const demand = computeMarketDemand(snapshot);
        if (Number.isFinite(demand.demandRatio)) {
          appetiteByCountry[countryId] = Math.round(demand.demandRatio * 1000) / 1000;
          result.appetitesRefreshed++;
        }
      }

      metadataOps.push({
        updateOne: {
          filter: { _id: currency },
          update: {
            $set: {
              targetCashLocal,
              liquidityTargetLocal: liquidityTarget,
              appetiteByCountry,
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
      result.poolsProcessed++;
    }
    if (stagedDeposits.length > 0 && (await applyDepositTransfers(db, stagedDeposits, turn, now))) {
      for (const transfer of stagedDeposits) {
        if (transfer.direction === "allocate") {
          result.allocatedFromDepositsByCurrency ??= {};
          result.allocatedFromDepositsByCurrency[transfer.currency] = transfer.amountLocal;
        } else {
          result.returnedToDepositsByCurrency ??= {};
          result.returnedToDepositsByCurrency[transfer.currency] = transfer.amountLocal;
        }
        await witnessBondPoolDepositTransfer(db, {
          currency: transfer.currency,
          direction: transfer.direction,
          amountLocal: transfer.amountLocal,
          bankMoves: transfer.bankMoves,
          now,
          ledgerContext: batch,
        });
      }
    }
    const settledSweeps = await Promise.allSettled(
      pendingSweeps.map(({ currency, amount }) =>
        debitBondPoolGated(db, currency, amount, "sweepOut", now, {
          ledgerContext: batch,
        }).then((debit) => ({ currency, ok: debit.ok, amount }))
      )
    );
    for (const outcome of settledSweeps) {
      if (outcome.status === "rejected") throw outcome.reason;
      if (outcome.value.ok)
        result.sweptLocalByCurrency[outcome.value.currency] = outcome.value.amount;
    }
    if (metadataOps.length) {
      await bondMarketPoolsCollection<BondMarketPool>(db).bulkWrite(metadataOps, {
        ordered: false,
      });
    }
    return result;
  });
}
