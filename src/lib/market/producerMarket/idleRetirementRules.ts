/**
 * Retirement of capacity that persistently sells nothing, on the funded stock
 * (gameConfig.producerIdleRetireStage >= 1). The legacy rule writes to the
 * legacy stock, which funded generation overwrites.
 *
 * Once a plant sells nothing past the grace period, retire a fixed share of
 * capacity above what its last sales justify, as extra depreciation on owned
 * units and their paid basis together. The write-off pays no cash, so no money
 * is created. Mothballed capacity past the same grace retires too: holding it
 * costs nothing and parking must not become free hoarding. A probe share is
 * always kept so demand return can be seen.
 *
 * Pure: last receipt and streak in, share to retire this turn out.
 */

import { offtakeUnits, type CaptiveProduct } from "./captiveDeliveryRules";

/** Consecutive zero-sales turns a plant may run before any capacity retires. */
export const IDLE_RETIRE_GRACE_TURNS = 6;
/** Consecutive low-sale turns before an AI/NPC plant retires chronically unused excess. */
export const CHRONIC_LOW_USE_GRACE_TURNS = 12;
/** Active-capacity utilization below which an AI/NPC plant counts as chronically underused. */
export const CHRONIC_LOW_USE_MAX_UTIL = 0.25;
/** Share of the unjustified capacity retired each turn. */
export const IDLE_RETIRE_RATE = 0.04;
/** Room above last sales that is kept. */
const IDLE_RETIRE_HEADROOM = 0.2;
/** Share of active capacity always kept as a probe run. */
export const IDLE_RETIRE_PROBE_SHARE = 0.1;

export function idleRetireFraction(input: {
  mothballed: boolean;
  /** Consecutive settled turns with no sales, before this turn. */
  zeroSalesTurns: number | undefined;
  /** Consecutive settled turns with low sell-through, before this turn. */
  lowSaleTurns?: number | undefined;
  /** Only AI/NPC plants retire chronically underused capacity while still selling. */
  isNpc?: boolean;
  /** Units sold last turn. */
  soldUnits: number;
  /** Units the plant could run at last turn (capacity x active share). */
  activeUnits: number;
}): number {
  const streak = input.zeroSalesTurns ?? 0;
  const sold = Number.isFinite(input.soldUnits) ? Math.max(0, input.soldUnits) : 0;
  const chronicNpcIdle =
    input.isNpc === true &&
    !input.mothballed &&
    (input.lowSaleTurns ?? 0) >= CHRONIC_LOW_USE_GRACE_TURNS &&
    input.activeUnits > 0 &&
    sold / input.activeUnits < CHRONIC_LOW_USE_MAX_UTIL;
  if (!(streak > IDLE_RETIRE_GRACE_TURNS) && !chronicNpcIdle) return 0;
  // A mothballed plant runs nothing and sells nothing: only the probe share is kept.
  if (input.mothballed) return IDLE_RETIRE_RATE * (1 - IDLE_RETIRE_PROBE_SHARE);
  if (!(input.activeUnits > 0)) return 0;
  const justified = Math.min(
    1,
    Math.max(IDLE_RETIRE_PROBE_SHARE, (sold * (1 + IDLE_RETIRE_HEADROOM)) / input.activeUnits)
  );
  return IDLE_RETIRE_RATE * (1 - justified);
}

/** Share of the retired book value paid back as a decommissioning grant when the knob is unset. */
export const DECOMMISSION_GRANT_DEFAULT_SHARE = 0.5;
/** Share of a fully claimed pool held back so float error never overdraws it. */
const POOL_FLOAT_MARGIN = 1e-9;

/** Whether retirement runs this turn: the stage is on and the transition window has closed. */
export function idleRetireActive(
  stage: number | undefined,
  turn: number,
  firstFundedTurn: number | undefined,
  inWindow: (turn: number, first: number) => boolean
): boolean {
  return (stage ?? 0) >= 1 && firstFundedTurn != null && !inWindow(turn, firstFundedTurn);
}

/**
 * Retirement share for one sector from its prior settled receipt; 0 without one.
 *
 * A mothballed plant's zero-sales streak only counts from the end of the
 * transition window (`windowEndTurn`): an owner who parks a plant during the
 * window, as the transition review suggests, gets the full grace after it
 * before any parked capacity retires.
 */
export interface IdleRetireSectorOptions {
  windowEndTurn?: number;
  isNpc?: boolean;
  captive?: boolean;
}

export function idleRetireSectorShare(
  sector: {
    mothballed?: boolean;
    producerZeroSalesTurns?: number;
    fundedLowSaleTurns?: number;
    producerSettlement?: {
      turn: number;
      soldUnits: number;
      activeUnits: number;
      products?: readonly CaptiveProduct[] | null;
    } | null;
  },
  currentTurn: number,
  options: IdleRetireSectorOptions = {}
): number {
  const { windowEndTurn, isNpc, captive } = options;
  const receipt = sector.producerSettlement;
  if (!receipt || receipt.turn !== currentTurn - 1) return 0;
  const mothballed = sector.mothballed === true;
  const soldUnits = captive
    ? offtakeUnits({
        soldUnits: receipt.soldUnits,
        products: receipt.products ?? undefined,
      })
    : receipt.soldUnits;
  const rawStreak =
    mothballed && windowEndTurn != null
      ? Math.min(sector.producerZeroSalesTurns ?? 0, Math.max(0, currentTurn - windowEndTurn))
      : sector.producerZeroSalesTurns;
  // When captive deliveries count as sales, any non-mothballed plant with
  // own-site offtake on the prior turn is not on a zero-sales streak (including
  // plants whose stored streak drifted upward before captive offtake was counted).
  const streak = captive && !mothballed && soldUnits > 0 ? 0 : rawStreak;
  return idleRetireFraction({
    mothballed,
    zeroSalesTurns: streak,
    lowSaleTurns: sector.fundedLowSaleTurns,
    isNpc,
    soldUnits,
    activeUnits: receipt.activeUnits,
  });
}

export interface DecommissionClaim {
  sectorId: string;
  countryId: string;
  /** Grant owed before the pool limit, in anchor units. */
  claim: number;
}

/**
 * Decommissioning grant: a share of the book value retired this turn, paid to
 * the owner only from the country's unspent public funding. Claims in a
 * country are scaled by the same factor when the pool cannot cover them, so
 * nothing is minted and nothing is paid from an empty pool.
 *
 * Pure: claims and each country's remaining pool in, payments out.
 */
export function decommissionGrant(input: {
  claims: readonly DecommissionClaim[];
  poolByCountry: ReadonlyMap<string, number>;
}): { payments: DecommissionClaim[]; coverageByCountry: Map<string, number> } {
  const totals = new Map<string, number>();
  for (const c of input.claims) {
    if (!(c.claim > 0) || !Number.isFinite(c.claim)) continue;
    totals.set(c.countryId, (totals.get(c.countryId) ?? 0) + c.claim);
  }
  const coverageByCountry = new Map<string, number>();
  for (const [country, total] of totals) {
    const pool = Math.max(0, input.poolByCountry.get(country) ?? 0);
    coverageByCountry.set(country, pool < total ? (pool / total) * (1 - POOL_FLOAT_MARGIN) : 1);
  }
  const payments = input.claims
    .map((c) => ({ ...c, claim: c.claim * (coverageByCountry.get(c.countryId) ?? 0) }))
    .filter((c) => c.claim > 0)
    .sort((a, b) => (a.sectorId < b.sectorId ? -1 : a.sectorId > b.sectorId ? 1 : 0));
  return { payments, coverageByCountry };
}
