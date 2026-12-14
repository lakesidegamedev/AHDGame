/**
 * Pure operational decisions for NPP corporations:
 *  - listing losing/stranded sectors for sale before deleting them for $0;
 *  - scaling logistics budget when site-capped and trimming excess overhead;
 *  - recording a concise 1-line turn decision summary for UI transparency.
 */
import { SPRAWL_SECTOR_THRESHOLD } from "@/lib/constants/corporationsTables";
import type { NppCorpStrategy } from "@/lib/turn/npp/corpStrategy";

/** Turns an NPP-listed losing sector stays on the market before final abandonment. */
export const NPP_LISTING_ABANDON_TURNS = 48;
/** Asking-price discount to capacity book value when listing a distressed sector. */
export const NPP_DISTRESSED_LISTING_BOOK_DISCOUNT = 0.65;
/** Maximum logistics budget share of revenue during site-capped expansion pushes. */
export const NPP_LOGISTICS_PUSH_MAX_SHARE = 0.12;
/** Extra revenue share added to logistics when profitable and blocked by site capacity. */
export const NPP_LOGISTICS_PUSH_INCREMENT = 0.04;

export type NppSectorExitDecision =
  | { action: "list"; priceAnchor: number; npvAnchor: number }
  | { action: "wait" }
  | { action: "delete" };

/**
 * Prefer listing a plant-bearing private sector for sale so another player or
 * NPP can acquire its assets instead of destroying it for $0. Only delete once
 * a listing has gone unsold through the abandonment window (or when no real
 * capacity exists to sell).
 */
export function decideNppSectorExit(input: {
  plantsEnabled: boolean;
  isStateOwned: boolean;
  capitalStock: number;
  capacityBookAnchor: number;
  alreadyListed: boolean;
  listedTurn?: number;
  currentTurn: number;
}): NppSectorExitDecision {
  if (!input.plantsEnabled || input.isStateOwned || !(input.capitalStock > 0)) {
    return { action: "delete" };
  }
  const book = Number.isFinite(input.capacityBookAnchor)
    ? Math.max(0, input.capacityBookAnchor)
    : 0;
  if (!(book >= 1)) return { action: "delete" };
  if (!input.alreadyListed) {
    const priceAnchor = Math.max(1, Math.round(book * NPP_DISTRESSED_LISTING_BOOK_DISCOUNT));
    return { action: "list", priceAnchor, npvAnchor: Math.round(book) };
  }
  if (
    typeof input.listedTurn === "number" &&
    Number.isFinite(input.listedTurn) &&
    input.currentTurn - input.listedTurn < NPP_LISTING_ABANDON_TURNS
  ) {
    return { action: "wait" };
  }
  return { action: "delete" };
}

/**
 * Scale logistics budget dynamically: boost when profitable and site-capped
 * (so logistics strength actually unlocks the next sector slot), and trim when
 * logistics capacity sits far above the current footprint.
 */
export function computeNppLogisticsBudget(input: {
  budgetRevenue: number;
  baseLogisticsPct: number;
  isProfitable: boolean;
  isCashCrisis: boolean;
  allowExpansion: boolean;
  effectiveSectors: number;
  logisticsSupportedSectors: number;
  headroomTarget: number;
  marginPct: number;
}): number {
  if (!(input.budgetRevenue > 0) || !Number.isFinite(input.budgetRevenue)) return 0;
  let pct = Math.max(0, input.baseLogisticsPct);
  const needsCapacity =
    input.effectiveSectors >= Math.max(1, input.logisticsSupportedSectors - input.headroomTarget);
  if (
    input.isProfitable &&
    !input.isCashCrisis &&
    input.allowExpansion &&
    needsCapacity &&
    input.marginPct >= 8
  ) {
    // Keep boost inside half the margin so overhead never turns a profitable corp negative.
    const safeCap = Math.min(NPP_LOGISTICS_PUSH_MAX_SHARE, (input.marginPct / 100) * 0.4);
    pct = Math.min(Math.max(pct, safeCap), pct + NPP_LOGISTICS_PUSH_INCREMENT);
  } else if (
    input.logisticsSupportedSectors > SPRAWL_SECTOR_THRESHOLD + 2 &&
    input.effectiveSectors + 5 <= input.logisticsSupportedSectors
  ) {
    // Trim only genuinely over-provisioned logistics networks paid above the free base threshold.
    pct = pct * 0.5;
  }
  return Math.round(input.budgetRevenue * pct);
}

export interface NppLastDecisionSummary {
  turn: number;
  strategy: NppCorpStrategy;
  summary: string;
  reason?: string;
  constraint?: string;
}

/** Build a compact, player-readable 1-line summary of the NPP CEO's latest turn decision. */
export function buildNppLastDecision(input: {
  turn: number;
  strategy: NppCorpStrategy;
  passive: boolean;
  foundedCount: number;
  reinvestedCount: number;
  listedCount: number;
  divestedCount: number;
  pricingAdjustments: number;
  entryReason?: string;
  isCashCrisis: boolean;
  debtDominant: boolean;
  corpMargin: number;
  groupMandateActive: boolean;
  allowInvestment: boolean;
}): NppLastDecisionSummary {
  if (input.passive) {
    return {
      turn: input.turn,
      strategy: input.strategy,
      summary: "Holding operations in passive caretaker mode",
      constraint: "passive_caretaker",
    };
  }
  const siteLabel = (count: number) => `${count} ${count === 1 ? "site" : "sites"}`;
  const actions: string[] = [];
  if (input.foundedCount > 0) actions.push(`Founded ${siteLabel(input.foundedCount)}`);
  if (input.reinvestedCount > 0) actions.push(`Expanded ${siteLabel(input.reinvestedCount)}`);
  if (input.listedCount > 0) actions.push(`Listed ${siteLabel(input.listedCount)} for sale`);
  if (input.divestedCount > 0) actions.push(`Closed ${siteLabel(input.divestedCount)}`);
  if (input.pricingAdjustments > 0)
    actions.push(`Adjusted pricing on ${siteLabel(input.pricingAdjustments)}`);

  let constraint: string | undefined;
  let reason: string | undefined;
  if (input.debtDominant) {
    constraint = "debt_dominant";
    reason = "Debt service exceeds operating income";
  } else if (input.isCashCrisis) {
    constraint = "cash_floor";
    reason = "Preserving operating cash reserve";
  } else if (!input.allowInvestment && input.groupMandateActive) {
    constraint = "parent_freeze";
    reason = "Investment paused by parent mandate";
  } else if (input.entryReason && input.entryReason !== "entered") {
    constraint = input.entryReason;
    reason = formatEntryReasonLabel(input.entryReason);
  } else if (input.corpMargin < 0) {
    constraint = "unprofitable";
    reason = "Stabilizing negative operating margin";
  }

  const summary =
    actions.length > 0
      ? actions.join(", ")
      : reason
        ? `Held capacity: ${reason}`
        : `Maintaining operations (${input.strategy})`;

  return {
    turn: input.turn,
    strategy: input.strategy,
    summary,
    ...(reason ? { reason } : {}),
    ...(constraint ? { constraint } : {}),
  };
}

function formatEntryReasonLabel(code: string): string {
  switch (code) {
    case "logistics_cap":
      return "Waiting on logistics capacity";
    case "cash_floor":
    case "insufficient_cash":
      return "Building cash above reserve floor";
    case "no_candidate":
    case "no_market_room":
    case "no_build_room":
      return "No profitable market room available";
    case "target_glutted":
      return "Holding expansion in oversupplied market";
    case "strategy_hold":
      return "Strategy holding expansion";
    case "cohort_wait":
      return "Waiting for scheduled review slot";
    case "unprofitable":
    case "margin_below_min":
      return "Margin below expansion threshold";
    default:
      return "Holding steady on current footprint";
  }
}
