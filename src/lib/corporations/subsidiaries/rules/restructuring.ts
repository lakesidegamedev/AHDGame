/**
 * Pure rules for subsidiary group restructuring: timed mergers (with
 * stock-for-stock rollover or freeze-out cash buyout), bidirectional sector
 * transfers, subsidiary specialization changes, and advisory fee routing.
 */
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import {
  TYPE_SWITCH_COOLDOWN_TURNS,
  TYPE_SWITCH_MARGIN_PENALTY,
  TYPE_SWITCH_PENALTY_TURNS,
} from "@/lib/constants/corporationsTables";

/** Share of restructuring fees routed into funded financial_services demand (remainder = treasury filing fee). */
export const GROUP_ADVISORY_MARKET_SHARE = 0.8;

export const GROUP_MERGE_BASE_TURNS = 24;
export const GROUP_MERGE_BANK_EXTRA_TURNS = 12;
export const GROUP_MERGE_MIN_TURNS = 12;
export const GROUP_MERGE_SPEEDUP_EXPONENT = 2;
export const GROUP_MERGE_BASE_FEE_ANCHOR = 2_500_000;
export const GROUP_MERGE_ASSET_FEE_RATE = 0.05;
export const GROUP_MERGE_BANK_FEE_ANCHOR = 5_000_000;
export const GROUP_MERGE_MINORITY_PREMIUM_RATE = 0.1;
export const GROUP_MERGE_MARGIN_PENALTY = -10;
export const GROUP_MERGE_COOLDOWN_TURNS = 48;

export const GROUP_TRANSFER_BASE_TURNS = 12;
export const GROUP_TRANSFER_LARGE_BATCH_TURNS = 18;
export const GROUP_TRANSFER_LARGE_BATCH_MIN = 6;
export const GROUP_TRANSFER_BASE_FEE_ANCHOR = 500_000;
export const GROUP_TRANSFER_PER_SECTOR_FEE_ANCHOR = 150_000;
export const GROUP_TRANSFER_MARGIN_PENALTY = -6;
export const GROUP_TRANSFER_COOLDOWN_TURNS = 24;

export const GROUP_FOCUS_PRIMARY_FEE_ANCHOR = 1_500_000;
export const GROUP_FOCUS_SECONDARY_FEE_ANCHOR = 500_000;
export const GROUP_FOCUS_PENALTY_TURNS = TYPE_SWITCH_PENALTY_TURNS;
export const GROUP_FOCUS_MARGIN_PENALTY = TYPE_SWITCH_MARGIN_PENALTY;
export const GROUP_FOCUS_COOLDOWN_TURNS = TYPE_SWITCH_PENALTY_TURNS + TYPE_SWITCH_COOLDOWN_TURNS;

export type GroupMergeDealMode = "wholly_owned" | "stock" | "cash";

export interface AdvisoryFeeSplit {
  totalFeeAnchor: number;
  advisoryAnchor: number;
  regulatoryAnchor: number;
  advisoryPerTurnAnchor: number;
}

export function computeAdvisoryFeeSplit(
  totalFeeAnchor: number,
  durationTurns: number
): AdvisoryFeeSplit {
  const safeTotal =
    Number.isFinite(totalFeeAnchor) && totalFeeAnchor > 0 ? Math.round(totalFeeAnchor) : 0;
  const safeTurns =
    Number.isFinite(durationTurns) && durationTurns > 0 ? Math.trunc(durationTurns) : 1;
  const advisoryAnchor = Math.round(safeTotal * GROUP_ADVISORY_MARKET_SHARE);
  const regulatoryAnchor = Math.max(0, safeTotal - advisoryAnchor);
  const advisoryPerTurnAnchor = advisoryAnchor > 0 ? advisoryAnchor / safeTurns : 0;
  return {
    totalFeeAnchor: safeTotal,
    advisoryAnchor,
    regulatoryAnchor,
    advisoryPerTurnAnchor,
  };
}

export interface GroupMergeQuoteInput {
  fromValuationAnchor: number;
  toValuationAnchor: number;
  /** Parent's voting/equity ownership percentage in the absorbed subsidiary (0..100). */
  fromOwnershipPct: number;
  /** Parent's voting/equity ownership percentage in the surviving corp (100 when target is parent). */
  toOwnershipPct: number;
  toIsParent: boolean;
  /** Whether the surviving corporation will be private after the merge. */
  takePrivate: boolean;
  requestedDealMode: "stock" | "cash";
  fromHasActiveBank: boolean;
  toHasActiveBank: boolean;
  fromBankCurrency?: string | null;
  toBankCurrency?: string | null;
  /** Optional shortened integration duration (clamped to [GROUP_MERGE_MIN_TURNS, baseTurns]). */
  targetTurns?: number | null;
  /** Net external face value of the absorbed subsidiary's bonds rolled into parent upfront cost. */
  fromBondPayoffAnchor?: number | null;
}

export interface GroupMergeQuote {
  twoBanks: boolean;
  currencyConflict: boolean;
  baseTurns: number;
  turns: number;
  expediteTurns: number;
  integrationFeeAnchor: number;
  speedupFeeAnchor: number;
  advisory: AdvisoryFeeSplit;
  hasMinority: boolean;
  fromMinorityShare: number;
  toMinorityShare: number;
  combinedValuationAnchor: number;
  stockParentPct: number;
  stockMinorityPct: number;
  exchangeRatio: number;
  stockAllowed: boolean;
  stockBlockReason: string | null;
  effectiveMode: GroupMergeDealMode;
  fromBuyoutAnchor: number;
  toBuyoutAnchor: number;
  cashBuyoutTotalAnchor: number;
  buyoutCostAnchor: number;
  bondPayoffAnchor: number;
  totalUpfrontAnchor: number;
  resultingOwnershipPct: number;
  marginPenaltyPts: number;
  cooldownTurns: number;
}

const clampPct = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0);

export function groupMergeBaseTurns(twoBanks: boolean): number {
  return GROUP_MERGE_BASE_TURNS + (twoBanks ? GROUP_MERGE_BANK_EXTRA_TURNS : 0);
}

export function clampGroupMergeTargetTurns(
  baseTurns: number,
  requestedTurns?: number | null
): number {
  const safeBase = Math.max(GROUP_MERGE_MIN_TURNS, Math.trunc(baseTurns));
  if (requestedTurns == null || !Number.isFinite(requestedTurns)) return safeBase;
  return Math.max(GROUP_MERGE_MIN_TURNS, Math.min(safeBase, Math.trunc(requestedTurns)));
}

/**
 * Convex extra financial-services advisory cost to shorten a merger from
 * `baseTurns` down to `targetTurns` (floor: `GROUP_MERGE_MIN_TURNS = 12`).
 * Doubling speed (`24t -> 12t`) costs +3x the base integration fee (4x total);
 * tripling speed on a two-bank merge (`36t -> 12t`) costs +8x (9x total).
 */
export function computeMergeSpeedupFeeAnchor(
  baseIntegrationFeeAnchor: number,
  baseTurns: number,
  targetTurns: number
): number {
  if (!Number.isFinite(baseIntegrationFeeAnchor) || !(baseIntegrationFeeAnchor > 0)) return 0;
  const safeBase = Math.max(GROUP_MERGE_MIN_TURNS, Math.trunc(baseTurns));
  const clamped = clampGroupMergeTargetTurns(safeBase, targetTurns);
  if (clamped >= safeBase) return 0;
  const multiplier = Math.pow(safeBase / clamped, GROUP_MERGE_SPEEDUP_EXPONENT) - 1;
  return Math.max(0, Math.round(baseIntegrationFeeAnchor * multiplier));
}

/**
 * Path-independent incremental financial-services fee to accelerate a merger
 * from `currentTotalTurns` down to `nextTotalTurns`. Accelerating in steps
 * costs the same total as paying upfront.
 */
export function computeMergeSpeedupDeltaAnchor(
  baseIntegrationFeeAnchor: number,
  baseTurns: number,
  currentTotalTurns: number,
  nextTotalTurns: number
): number {
  const safeBase = Math.max(GROUP_MERGE_MIN_TURNS, Math.trunc(baseTurns));
  const cur = clampGroupMergeTargetTurns(safeBase, currentTotalTurns);
  const next = clampGroupMergeTargetTurns(safeBase, nextTotalTurns);
  if (next >= cur) return 0;
  const targetCumulative = computeMergeSpeedupFeeAnchor(baseIntegrationFeeAnchor, safeBase, next);
  const currentCumulative = computeMergeSpeedupFeeAnchor(baseIntegrationFeeAnchor, safeBase, cur);
  return Math.max(0, targetCumulative - currentCumulative);
}

export function quoteGroupMerge(input: GroupMergeQuoteInput): GroupMergeQuote {
  const fromVal = Math.max(
    0,
    Number.isFinite(input.fromValuationAnchor) ? input.fromValuationAnchor : 0
  );
  const toVal = Math.max(0, Number.isFinite(input.toValuationAnchor) ? input.toValuationAnchor : 0);
  const fromPct = clampPct(input.fromOwnershipPct);
  const toPct = input.toIsParent ? 100 : clampPct(input.toOwnershipPct);

  const twoBanks = input.fromHasActiveBank && input.toHasActiveBank;
  const currencyConflict =
    twoBanks &&
    (!input.fromBankCurrency ||
      !input.toBankCurrency ||
      input.fromBankCurrency !== input.toBankCurrency);

  const baseTurns = groupMergeBaseTurns(twoBanks);
  const turns = clampGroupMergeTargetTurns(baseTurns, input.targetTurns);
  const expediteTurns = Math.max(0, baseTurns - turns);
  const integrationFeeAnchor = Math.round(
    GROUP_MERGE_BASE_FEE_ANCHOR +
      fromVal * GROUP_MERGE_ASSET_FEE_RATE +
      (twoBanks ? GROUP_MERGE_BANK_FEE_ANCHOR : 0)
  );
  const baseSplit = computeAdvisoryFeeSplit(integrationFeeAnchor, turns);
  const speedupFeeAnchor = computeMergeSpeedupFeeAnchor(integrationFeeAnchor, baseTurns, turns);
  const totalAdvisoryAnchor = baseSplit.advisoryAnchor + speedupFeeAnchor;
  const advisory: AdvisoryFeeSplit = {
    totalFeeAnchor: integrationFeeAnchor + speedupFeeAnchor,
    advisoryAnchor: totalAdvisoryAnchor,
    regulatoryAnchor: baseSplit.regulatoryAnchor,
    advisoryPerTurnAnchor: totalAdvisoryAnchor > 0 ? totalAdvisoryAnchor / turns : 0,
  };

  const fromMinorityShare = Math.max(0, (100 - fromPct) / 100);
  const toMinorityShare = input.toIsParent ? 0 : Math.max(0, (100 - toPct) / 100);
  const hasMinority = fromMinorityShare > 1e-6 || toMinorityShare > 1e-6;

  const combinedValuationAnchor = fromVal + toVal;
  const parentEquity = fromVal * (fromPct / 100) + toVal * (toPct / 100);
  const stockParentPct =
    combinedValuationAnchor > 0 ? (parentEquity / combinedValuationAnchor) * 100 : 100;
  const stockMinorityPct = Math.max(0, 100 - stockParentPct);
  const exchangeRatio = toVal > 0 ? fromVal / toVal : 1;

  const stockBlockReason = !hasMinority
    ? null
    : input.toIsParent
      ? "Minority shares cannot be rolled into the parent corporation. Use a cash buyout."
      : input.takePrivate
        ? "Stock-for-stock rollover requires a public surviving corporation."
        : !(fromVal > 0 && toVal > 0)
          ? "Both companies need a positive valuation for stock-for-stock conversion."
          : stockParentPct <= 50
            ? `Parent control would fall to ${stockParentPct.toFixed(1)}% (must remain above 50%).`
            : null;
  const stockAllowed = hasMinority && stockBlockReason === null;

  const effectiveMode: GroupMergeDealMode = !hasMinority
    ? "wholly_owned"
    : input.requestedDealMode === "stock" && stockAllowed
      ? "stock"
      : "cash";

  const fromBuyoutAnchor =
    fromMinorityShare > 1e-6
      ? Math.round(fromVal * fromMinorityShare * (1 + GROUP_MERGE_MINORITY_PREMIUM_RATE))
      : 0;
  const toBuyoutAnchor =
    toMinorityShare > 1e-6
      ? Math.round(toVal * toMinorityShare * (1 + GROUP_MERGE_MINORITY_PREMIUM_RATE))
      : 0;
  const cashBuyoutTotalAnchor = fromBuyoutAnchor + toBuyoutAnchor;
  const buyoutCostAnchor = effectiveMode === "cash" ? cashBuyoutTotalAnchor : 0;
  const bondPayoffAnchor =
    input.fromBondPayoffAnchor != null &&
    Number.isFinite(input.fromBondPayoffAnchor) &&
    input.fromBondPayoffAnchor > 0
      ? Math.round(input.fromBondPayoffAnchor)
      : 0;
  const totalUpfrontAnchor =
    integrationFeeAnchor + speedupFeeAnchor + buyoutCostAnchor + bondPayoffAnchor;
  const resultingOwnershipPct =
    effectiveMode === "stock" ? Math.round(stockParentPct * 100) / 100 : 100;

  return {
    twoBanks,
    currencyConflict,
    baseTurns,
    turns,
    expediteTurns,
    integrationFeeAnchor,
    speedupFeeAnchor,
    advisory,
    hasMinority,
    fromMinorityShare,
    toMinorityShare,
    combinedValuationAnchor,
    stockParentPct,
    stockMinorityPct,
    exchangeRatio,
    stockAllowed,
    stockBlockReason,
    effectiveMode,
    fromBuyoutAnchor,
    toBuyoutAnchor,
    cashBuyoutTotalAnchor,
    buyoutCostAnchor,
    bondPayoffAnchor,
    totalUpfrontAnchor,
    resultingOwnershipPct,
    marginPenaltyPts: GROUP_MERGE_MARGIN_PENALTY,
    cooldownTurns: GROUP_MERGE_COOLDOWN_TURNS,
  };
}

export interface GroupTransferQuote {
  sectorCount: number;
  turns: number;
  feeAnchor: number;
  advisory: AdvisoryFeeSplit;
  marginPenaltyPts: number;
  cooldownTurns: number;
}

export function quoteGroupSectorTransfer(sectorCount: number): GroupTransferQuote {
  const count = Number.isFinite(sectorCount) && sectorCount > 0 ? Math.trunc(sectorCount) : 0;
  const turns =
    count >= GROUP_TRANSFER_LARGE_BATCH_MIN
      ? GROUP_TRANSFER_LARGE_BATCH_TURNS
      : GROUP_TRANSFER_BASE_TURNS;
  const feeAnchor =
    count > 0 ? GROUP_TRANSFER_BASE_FEE_ANCHOR + count * GROUP_TRANSFER_PER_SECTOR_FEE_ANCHOR : 0;
  return {
    sectorCount: count,
    turns,
    feeAnchor,
    advisory: computeAdvisoryFeeSplit(feeAnchor, turns),
    marginPenaltyPts: GROUP_TRANSFER_MARGIN_PENALTY,
    cooldownTurns: GROUP_TRANSFER_COOLDOWN_TURNS,
  };
}

export interface SubsidiaryFocusQuote {
  primaryChanged: boolean;
  secondaryChanged: boolean;
  feeAnchor: number;
  advisory: AdvisoryFeeSplit;
  penaltyTurns: number;
  marginPenaltyPts: number;
  cooldownTurns: number;
}

export function quoteSubsidiaryFocusChange(input: {
  currentPrimary: OperatingSectorType;
  currentSecondary: OperatingSectorType | null;
  nextPrimary: OperatingSectorType;
  nextSecondary: OperatingSectorType | null;
}): SubsidiaryFocusQuote {
  const primaryChanged = input.nextPrimary !== input.currentPrimary;
  const secondaryChanged = (input.nextSecondary ?? null) !== (input.currentSecondary ?? null);
  const feeAnchor =
    (primaryChanged ? GROUP_FOCUS_PRIMARY_FEE_ANCHOR : 0) +
    (secondaryChanged ? GROUP_FOCUS_SECONDARY_FEE_ANCHOR : 0);
  return {
    primaryChanged,
    secondaryChanged,
    feeAnchor,
    advisory: computeAdvisoryFeeSplit(feeAnchor, GROUP_FOCUS_PENALTY_TURNS),
    penaltyTurns: GROUP_FOCUS_PENALTY_TURNS,
    marginPenaltyPts: GROUP_FOCUS_MARGIN_PENALTY,
    cooldownTurns: GROUP_FOCUS_COOLDOWN_TURNS,
  };
}

export interface CapTableHolder {
  key: string;
  shares: number;
  superShares?: number;
}

export interface StockSwapCapTableInput {
  toTotalShares: number;
  toPublicFloat: number;
  toHolders: readonly CapTableHolder[];
  toValuationAnchor: number;
  fromTotalShares: number;
  fromPublicFloat: number;
  fromHolders: readonly CapTableHolder[];
  fromValuationAnchor: number;
  /** Holder key for the controlling parent corporation (for post-merge voting check). */
  parentHolderKey: string;
  superShareMultiplier?: number;
}

export interface StockSwapCapTableResult {
  totalShares: number;
  publicFloat: number;
  holders: CapTableHolder[];
  issuedShares: number;
  parentVotingPct: number;
}

/**
 * Computes an exact integer-share cap table for a stock-for-stock merger.
 * Every absorbed shareholder and the absorbed public float receive newly
 * issued surviving shares proportional to `fromValuationAnchor / toValuationAnchor`,
 * preserving `sum(holders.shares) + publicFloat === totalShares`.
 */
export function computeStockForStockCapTable(
  input: StockSwapCapTableInput
): StockSwapCapTableResult {
  const toTotal = Math.max(1, Math.round(input.toTotalShares));
  const fromTotal = Math.max(1, Math.round(input.fromTotalShares));
  const ratio =
    input.toValuationAnchor > 0 && input.fromValuationAnchor > 0
      ? input.fromValuationAnchor / input.toValuationAnchor
      : 1;
  const targetIssued = Math.max(1, Math.round(toTotal * ratio));

  // Allocate `targetIssued` across absorbed holders + absorbed publicFloat via largest-remainder.
  const buckets: Array<{
    key: string;
    isFloat: boolean;
    raw: number;
    whole: number;
    frac: number;
  }> = [];
  for (const h of input.fromHolders) {
    if (!(h.shares > 0)) continue;
    const exact = (h.shares / fromTotal) * targetIssued;
    const whole = Math.floor(exact);
    buckets.push({ key: h.key, isFloat: false, raw: exact, whole, frac: exact - whole });
  }
  const fromFloat = Math.max(0, Math.round(input.fromPublicFloat));
  if (fromFloat > 0) {
    const exact = (fromFloat / fromTotal) * targetIssued;
    const whole = Math.floor(exact);
    buckets.push({ key: "__float__", isFloat: true, raw: exact, whole, frac: exact - whole });
  }

  let allocated = buckets.reduce((s, b) => s + b.whole, 0);
  const remainder = targetIssued - allocated;
  if (remainder > 0 && buckets.length > 0) {
    const order = [...buckets].sort((a, b) => b.frac - a.frac || (a.key < b.key ? -1 : 1));
    for (let i = 0; i < remainder; i++) {
      order[i % order.length]!.whole += 1;
    }
    allocated = targetIssued;
  }

  const mergedHolders = new Map<string, CapTableHolder>();
  for (const h of input.toHolders) {
    if (!(h.shares > 0)) continue;
    const existing = mergedHolders.get(h.key);
    if (existing) {
      existing.shares += Math.round(h.shares);
      if (h.superShares && h.superShares > 0) {
        existing.superShares = (existing.superShares ?? 0) + Math.round(h.superShares);
      }
    } else {
      mergedHolders.set(h.key, {
        key: h.key,
        shares: Math.round(h.shares),
        ...(h.superShares && h.superShares > 0 ? { superShares: Math.round(h.superShares) } : {}),
      });
    }
  }

  let nextFloat = Math.max(0, Math.round(input.toPublicFloat));
  for (const b of buckets) {
    if (!(b.whole > 0)) continue;
    if (b.isFloat) {
      nextFloat += b.whole;
    } else {
      const existing = mergedHolders.get(b.key);
      if (existing) {
        existing.shares += b.whole;
      } else {
        mergedHolders.set(b.key, { key: b.key, shares: b.whole });
      }
    }
  }

  const holders = [...mergedHolders.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
  const totalShares = holders.reduce((s, h) => s + h.shares, 0) + nextFloat;

  const mult =
    typeof input.superShareMultiplier === "number" && input.superShareMultiplier > 1
      ? input.superShareMultiplier
      : 1;
  let totalVotes = nextFloat;
  let parentVotes = 0;
  for (const h of holders) {
    const supers = Math.min(h.shares, Math.max(0, h.superShares ?? 0));
    const votes = h.shares + supers * (mult - 1);
    totalVotes += votes;
    if (h.key === input.parentHolderKey) parentVotes += votes;
  }
  const parentVotingPct = totalVotes > 0 ? (parentVotes / totalVotes) * 100 : 0;

  return {
    totalShares,
    publicFloat: nextFloat,
    holders,
    issuedShares: allocated,
    parentVotingPct,
  };
}

/** Active restructuring margin drag (negative percentage points) on one corporation for `turn`. */
export function groupRestructuringMarginPenalty(
  penalty: { mergeUntilTurn?: number; transferUntilTurn?: number } | null | undefined,
  turn: number | null | undefined
): number {
  if (!penalty || turn == null || !Number.isFinite(turn)) return 0;
  let total = 0;
  if (typeof penalty.mergeUntilTurn === "number" && turn < penalty.mergeUntilTurn) {
    total += GROUP_MERGE_MARGIN_PENALTY;
  }
  if (typeof penalty.transferUntilTurn === "number" && turn < penalty.transferUntilTurn) {
    total += GROUP_TRANSFER_MARGIN_PENALTY;
  }
  return total;
}

export function groupCooldownRemaining(
  lastTurn: number | null | undefined,
  cooldownTurns: number,
  currentTurn: number
): number {
  if (typeof lastTurn !== "number" || !Number.isFinite(lastTurn)) return 0;
  return Math.max(0, lastTurn + cooldownTurns - currentTurn);
}

export interface GroupMergeCooldownCheck {
  blocked: boolean;
  fromLeft: number;
  toLeft: number;
  reason: string | null;
}

/** Checks per-corporation merger cooldown on both merging parties. */
export function checkGroupMergeCooldown(input: {
  fromName: string;
  fromLastMergeTurn?: number | null;
  toName: string;
  toLastMergeTurn?: number | null;
  currentTurn: number;
}): GroupMergeCooldownCheck {
  const fromLeft = groupCooldownRemaining(
    input.fromLastMergeTurn,
    GROUP_MERGE_COOLDOWN_TURNS,
    input.currentTurn
  );
  const toLeft = groupCooldownRemaining(
    input.toLastMergeTurn,
    GROUP_MERGE_COOLDOWN_TURNS,
    input.currentTurn
  );
  if (fromLeft > 0) {
    return {
      blocked: true,
      fromLeft,
      toLeft,
      reason: `${input.fromName} is on merger cooldown for ${fromLeft} more turn(s).`,
    };
  }
  if (toLeft > 0) {
    return {
      blocked: true,
      fromLeft,
      toLeft,
      reason: `${input.toName} is on merger cooldown for ${toLeft} more turn(s).`,
    };
  }
  return { blocked: false, fromLeft: 0, toLeft: 0, reason: null };
}

export interface AdvisoryScheduleSlice {
  startTurn: number;
  endTurn: number;
  perTurnAnchor: number;
}

export interface AdvisoryCancellationResult {
  elapsedTurns: number;
  unspentTurns: number;
  deliveredAnchor: number;
  refundAnchor: number;
}

/**
 * Computes how many advisory turns have already settled on `<= currentTurn`
 * versus how many remain unspent on `> currentTurn` for a transition's
 * schedules. Keeps cancellation refunds strictly conserved.
 */
export function computeAdvisoryCancellation(
  schedules: readonly AdvisoryScheduleSlice[],
  startedTurn: number,
  currentTurn: number
): AdvisoryCancellationResult {
  let elapsedTurns = 0;
  let unspentTurns = 0;
  let deliveredRaw = 0;
  let refundRaw = 0;

  for (const s of schedules) {
    if (!Number.isFinite(s.perTurnAnchor) || !(s.perTurnAnchor > 0)) continue;
    const firstDeliverable = Math.max(Math.trunc(s.startTurn), Math.trunc(startedTurn) + 1);
    const lastDeliverable = Math.trunc(s.endTurn);
    if (lastDeliverable < firstDeliverable) continue;

    const deliveredEnd = Math.min(lastDeliverable, Math.trunc(currentTurn));
    const el = deliveredEnd >= firstDeliverable ? deliveredEnd - firstDeliverable + 1 : 0;

    const unspentStart = Math.max(firstDeliverable, Math.trunc(currentTurn) + 1);
    const un = lastDeliverable >= unspentStart ? lastDeliverable - unspentStart + 1 : 0;

    elapsedTurns += el;
    unspentTurns += un;
    deliveredRaw += el * s.perTurnAnchor;
    refundRaw += un * s.perTurnAnchor;
  }

  return {
    elapsedTurns,
    unspentTurns,
    deliveredAnchor: Math.round(deliveredRaw),
    refundAnchor: Math.round(refundRaw),
  };
}

export interface GroupMergeExpediteInput {
  startedTurn: number;
  currentEndsTurn: number;
  baseTurns: number;
  baseIntegrationFeeAnchor: number;
  currentTurn: number;
  existingSchedules: readonly AdvisoryScheduleSlice[];
  requestedEndsTurn?: number | null;
}

export interface GroupMergeExpediteQuote {
  canExpedite: boolean;
  blockReason: string | null;
  minEndsTurn: number;
  maxEndsTurn: number;
  currentTotalTurns: number;
  nextEndsTurn: number;
  nextTotalTurns: number;
  turnsSaved: number;
  remainingTurnsAfter: number;
  extraAdvisoryAnchor: number;
  unspentAdvisoryAnchor: number;
  newRemainingAdvisoryAnchor: number;
  newPerTurnAnchor: number;
}

/**
 * Quotes speeding up an in-progress merger using the same cumulative convex
 * curve as initiation. Repacks unspent base/prior advisory plus 100% of the
 * incremental speedup surcharge evenly across `[currentTurn + 1, nextEndsTurn]`.
 */
export function quoteGroupMergeExpedite(input: GroupMergeExpediteInput): GroupMergeExpediteQuote {
  const safeBaseTurns = Math.max(GROUP_MERGE_MIN_TURNS, Math.trunc(input.baseTurns));
  const started = Math.trunc(input.startedTurn);
  const currentEnds = Math.trunc(input.currentEndsTurn);
  const currentTurn = Math.trunc(input.currentTurn);
  const currentTotalTurns = Math.max(1, currentEnds - started);

  const minEndsTurn = Math.max(started + GROUP_MERGE_MIN_TURNS, currentTurn + 1);
  const maxEndsTurn = currentEnds - 1;
  const cancellation = computeAdvisoryCancellation(input.existingSchedules, started, currentTurn);

  if (currentTurn >= currentEnds) {
    return {
      canExpedite: false,
      blockReason: "This merger is already due to settle.",
      minEndsTurn,
      maxEndsTurn,
      currentTotalTurns,
      nextEndsTurn: currentEnds,
      nextTotalTurns: currentTotalTurns,
      turnsSaved: 0,
      remainingTurnsAfter: 0,
      extraAdvisoryAnchor: 0,
      unspentAdvisoryAnchor: cancellation.refundAnchor,
      newRemainingAdvisoryAnchor: cancellation.refundAnchor,
      newPerTurnAnchor: 0,
    };
  }

  if (minEndsTurn > maxEndsTurn) {
    return {
      canExpedite: false,
      blockReason: `Merger is already at the ${GROUP_MERGE_MIN_TURNS}-turn minimum or finishes next turn.`,
      minEndsTurn,
      maxEndsTurn,
      currentTotalTurns,
      nextEndsTurn: currentEnds,
      nextTotalTurns: currentTotalTurns,
      turnsSaved: 0,
      remainingTurnsAfter: Math.max(0, currentEnds - currentTurn),
      extraAdvisoryAnchor: 0,
      unspentAdvisoryAnchor: cancellation.refundAnchor,
      newRemainingAdvisoryAnchor: cancellation.refundAnchor,
      newPerTurnAnchor: 0,
    };
  }

  const rawRequested =
    input.requestedEndsTurn != null && Number.isFinite(input.requestedEndsTurn)
      ? Math.trunc(input.requestedEndsTurn)
      : minEndsTurn;
  const nextEndsTurn = Math.max(minEndsTurn, Math.min(maxEndsTurn, rawRequested));
  const nextTotalTurns = nextEndsTurn - started;
  const turnsSaved = currentEnds - nextEndsTurn;
  const remainingTurnsAfter = Math.max(1, nextEndsTurn - currentTurn);

  const extraAdvisoryAnchor = computeMergeSpeedupDeltaAnchor(
    input.baseIntegrationFeeAnchor,
    safeBaseTurns,
    currentTotalTurns,
    nextTotalTurns
  );
  const newRemainingAdvisoryAnchor = cancellation.refundAnchor + extraAdvisoryAnchor;
  const newPerTurnAnchor = newRemainingAdvisoryAnchor / remainingTurnsAfter;

  return {
    canExpedite: true,
    blockReason: null,
    minEndsTurn,
    maxEndsTurn,
    currentTotalTurns,
    nextEndsTurn,
    nextTotalTurns,
    turnsSaved,
    remainingTurnsAfter,
    extraAdvisoryAnchor,
    unspentAdvisoryAnchor: cancellation.refundAnchor,
    newRemainingAdvisoryAnchor,
    newPerTurnAnchor,
  };
}

/** Active per-turn advisory spend scheduled for the next upcoming turn (`currentTurn + 1`). */
export function activeAdvisorySpendPerTurn(
  schedules: readonly AdvisoryScheduleSlice[] | undefined,
  currentTurn: number
): number {
  if (!schedules || schedules.length === 0) return 0;
  const nextTurn = Math.trunc(currentTurn) + 1;
  return schedules.reduce(
    (sum, s) =>
      nextTurn >= s.startTurn && nextTurn <= s.endTurn && Number.isFinite(s.perTurnAnchor)
        ? sum + Math.max(0, s.perTurnAnchor)
        : sum,
    0
  );
}
