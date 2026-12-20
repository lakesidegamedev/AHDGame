/**
 * Pure conserved deposit-allocation rules for per-currency bond market pools.
 *
 * Moves real institutional/household deposit liquidity between same-currency
 * `centralBanks.externalBroadMoney` and `bondMarketPools.cashLocal` so bond
 * market depth scales with broad money (M2) without minting money.
 *
 * Plain data in, plain data out: no database, clock, or randomness.
 */

import { cashAmountWithinPrecision } from "@/lib/banking/rules/representedCashDelta";
import type { BondMarketPoolFlowKind } from "@/lib/db/types/bondMarketPool";

/** Target secondary-liquidity share of currency M2 when conserved deposit allocation is on. */
export const BOND_POOL_DEPOSIT_TARGET_M2_SHARE = 0.1;
/** Share of a pool's liquidity shortfall allocated from deposits per turn. */
export const BOND_POOL_DEPOSIT_SHORTFALL_RATE = 0.02;
/** Cumulative net deposit allocation cap as a share of currency M2. */
export const BOND_POOL_DEPOSIT_NET_M2_CAP_SHARE = 0.25;
/** Protected floor on same-currency externalBroadMoney as a share of combined depositor funds. */
export const BOND_POOL_EXTERNAL_DEPOSIT_FLOOR_SHARE = 0.5;
/** Maximum share of remaining externalBroadMoney transferred in a single turn. */
export const BOND_POOL_EXTERNAL_DEPOSIT_MAX_TURN_SHARE = 0.005;

export interface DepositBankBalance {
  id: string;
  balanceLocal: number;
}

export interface DepositBankMove {
  bankId: string;
  amountLocal: number;
}

export interface DepositAllocationPlan {
  totalLocal: number;
  bankMoves: DepositBankMove[];
}

export interface DepositReturnPlan {
  depositReturnLocal: number;
  residualSweepLocal: number;
  bankMoves: DepositBankMove[];
}

function positiveFinite(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function roundCents(value: number): number {
  if (Math.abs(value) > 9e13) return Math.round(value);
  return Math.round(value * 100) / 100;
}

function sumMoves(moves: readonly DepositBankMove[]): number {
  const raw = moves.reduce((sum, move) => sum + move.amountLocal, 0);
  return Math.abs(raw) <= 9e13 ? roundCents(raw) : raw;
}

/**
 * Cumulative net cash transferred into a bond pool from same-currency external
 * deposits (`openingAllocationIn + depositAllocationIn - depositReturnOut`).
 */
export function netBondPoolDepositAllocation(
  lifetime?: Partial<Record<BondMarketPoolFlowKind, number>>
): number {
  const allocated =
    positiveFinite(lifetime?.openingAllocationIn) + positiveFinite(lifetime?.depositAllocationIn);
  const returned = positiveFinite(lifetime?.depositReturnOut);
  return Math.max(0, allocated - returned);
}

/**
 * Liquidity target for a currency's bond market pool. When conserved deposit
 * allocation is enabled, lifts the target floor to 10% of current M2 so live
 * pools re-target and scale as broad money grows; otherwise preserves the
 * existing calibrated target unchanged.
 */
export function resolveBondPoolLiquidityTarget(input: {
  calibratedTargetLocal: number;
  latestM2Local?: number;
  depositAllocationEnabled: boolean;
}): number {
  const calibrated = positiveFinite(input.calibratedTargetLocal);
  if (!input.depositAllocationEnabled) return roundCents(calibrated);
  const latestM2 = positiveFinite(input.latestM2Local);
  if (!(latestM2 > 0)) return roundCents(calibrated);
  return roundCents(Math.max(calibrated, latestM2 * BOND_POOL_DEPOSIT_TARGET_M2_SHARE));
}

function apportionMoves(
  total: number,
  banks: readonly DepositBankBalance[],
  sign: -1 | 1
): DepositBankMove[] {
  const sorted = [...banks]
    .map((bank) => ({ id: bank.id, balanceLocal: positiveFinite(bank.balanceLocal) }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const weighted =
    sign === -1
      ? sorted.filter((bank) => bank.balanceLocal > 0)
      : sorted.some((bank) => bank.balanceLocal > 0)
        ? sorted.filter((bank) => bank.balanceLocal > 0)
        : sorted;
  if (weighted.length === 0 || !(total > 0)) return [];

  let remainingWeight = weighted.reduce(
    (sum, bank) => sum + (bank.balanceLocal > 0 ? bank.balanceLocal : 1),
    0
  );
  let remaining = total;
  const moves: DepositBankMove[] = [];

  for (let i = 0; i < weighted.length && remaining > 0; i++) {
    const bank = weighted[i]!;
    const weight = bank.balanceLocal > 0 ? bank.balanceLocal : 1;
    const isLast = i === weighted.length - 1;
    const desired = isLast ? remaining : remaining * (weight / remainingWeight);
    const bounded = sign === -1 ? Math.min(desired, bank.balanceLocal) : desired;
    const exact = cashAmountWithinPrecision(bank.balanceLocal, sign * bounded);
    if (exact > 0) {
      moves.push({ bankId: bank.id, amountLocal: exact });
      remaining = Math.max(0, remaining - exact);
    }
    remainingWeight = Math.max(0, remainingWeight - weight);
  }
  return moves;
}

/**
 * Plan a conserved per-turn allocation from same-currency `externalBroadMoney`
 * into a bond pool that sits below its M2-scaled liquidity target.
 *
 * Three independent guardrails keep bank deposits protected:
 * 1. Cumulative net deposit allocation never exceeds 25% of currency M2.
 * 2. External deposits never drop below 50% of combined depositor funds
 *    (`externalBroadMoney + netDepositAllocationLocal`).
 * 3. Single-turn transfer is capped at 2% of shortfall and 0.5% of deposits.
 */
export function planBondPoolDepositAllocation(input: {
  cashLocal: number;
  liquidityTargetLocal: number;
  m2Local: number;
  netDepositAllocationLocal: number;
  sources: readonly DepositBankBalance[];
}): DepositAllocationPlan {
  const cash = positiveFinite(input.cashLocal);
  const target = positiveFinite(input.liquidityTargetLocal);
  const m2 = positiveFinite(input.m2Local);
  const netAllocated = positiveFinite(input.netDepositAllocationLocal);
  const shortfall = Math.max(0, target - cash);
  if (!(shortfall > 0) || !(m2 > 0)) return { totalLocal: 0, bankMoves: [] };

  const totalExternal = input.sources.reduce(
    (sum, bank) => sum + positiveFinite(bank.balanceLocal),
    0
  );
  if (!(totalExternal > 0)) return { totalLocal: 0, bankMoves: [] };

  const m2Headroom = Math.max(0, m2 * BOND_POOL_DEPOSIT_NET_M2_CAP_SHARE - netAllocated);
  const combinedDepositorPool = totalExternal + netAllocated;
  const floorHeadroom = Math.max(
    0,
    totalExternal - combinedDepositorPool * BOND_POOL_EXTERNAL_DEPOSIT_FLOOR_SHARE
  );
  const turnPaceCap = totalExternal * BOND_POOL_EXTERNAL_DEPOSIT_MAX_TURN_SHARE;
  const rawTotal = Math.min(
    shortfall * BOND_POOL_DEPOSIT_SHORTFALL_RATE,
    m2Headroom,
    floorHeadroom,
    turnPaceCap,
    totalExternal
  );
  const alignedTotal = cashAmountWithinPrecision(cash, rawTotal);
  if (!(alignedTotal > 0)) return { totalLocal: 0, bankMoves: [] };

  const bankMoves = apportionMoves(alignedTotal, input.sources, -1);
  const totalLocal = sumMoves(bankMoves);
  if (!(totalLocal > 0)) return { totalLocal: 0, bankMoves: [] };
  return { totalLocal, bankMoves };
}

/**
 * Split a bond-pool excess sweep into a conserved return back to same-currency
 * `externalBroadMoney` (up to the net deposit-funded allocation) plus any
 * residual excluded-inventory sweep.
 */
export function planBondPoolDepositReturn(input: {
  sweepLocal: number;
  netDepositAllocationLocal: number;
  targets: readonly DepositBankBalance[];
}): DepositReturnPlan {
  const sweep = roundCents(positiveFinite(input.sweepLocal));
  if (!(sweep > 0)) return { depositReturnLocal: 0, residualSweepLocal: 0, bankMoves: [] };

  const returnable = Math.min(sweep, positiveFinite(input.netDepositAllocationLocal));
  if (!(returnable > 0) || input.targets.length === 0) {
    return { depositReturnLocal: 0, residualSweepLocal: sweep, bankMoves: [] };
  }

  const bankMoves = apportionMoves(returnable, input.targets, 1);
  const depositReturnLocal = sumMoves(bankMoves);
  if (!(depositReturnLocal > 0)) {
    return { depositReturnLocal: 0, residualSweepLocal: sweep, bankMoves: [] };
  }
  const residualSweepLocal = Math.max(0, roundCents(sweep - depositReturnLocal));
  return { depositReturnLocal, residualSweepLocal, bankMoves };
}
