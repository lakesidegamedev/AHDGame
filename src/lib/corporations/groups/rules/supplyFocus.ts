/**
 * Pure decision rules for subsidiaries operating under the Group Supply
 * (`objective: "supply"`) mandate.
 *
 * Evaluates whether a sector's output feeds ongoing group input demand or an
 * active group commodity deficit, then derives consistent priorities for
 * unmothballing, mothball protection, capex ranking, and competitive supply
 * pricing.
 */
import type { CorporateSector } from "@/lib/db/types";
import { groupNeedForSector, type GroupSupplyNeeds } from "@/lib/corporations/groups/supplyNeeds";

export interface GroupSupplySectorStatus {
  /** True when sister or parent sectors consume at least one commodity this sector produces. */
  feedsGroup: boolean;
  /** True when the group reported unmet (missing) input units for this sector's outputs. */
  hasDeficit: boolean;
  neededUnits: number;
  missingUnits: number;
}

const NO_GROUP_SUPPLY_STATUS: GroupSupplySectorStatus = {
  feedsGroup: false,
  hasDeficit: false,
  neededUnits: 0,
  missingUnits: 0,
};

/** Evaluate how strongly a sector's current output mix serves the group's input needs. */
export function evaluateGroupSupplySectorStatus(
  sector: Pick<
    CorporateSector,
    "sectorType" | "strategyId" | "transitionFromStrategyId" | "transitionStartTurn"
  >,
  needs: GroupSupplyNeeds | undefined,
  turn: number
): GroupSupplySectorStatus {
  if (!needs || needs.size === 0) return NO_GROUP_SUPPLY_STATUS;
  const need = groupNeedForSector(sector, needs, turn);
  return {
    feedsGroup: need.neededUnits > 0,
    hasDeficit: need.missingUnits > 0,
    neededUnits: need.neededUnits,
    missingUnits: need.missingUnits,
  };
}

/**
 * Group-critical plants should not be prematurely mothballed on open-market
 * glut or throttle-floor readings while sister corporations rely on their output.
 */
export function shouldProtectFromGroupSupplyMothball(status: GroupSupplySectorStatus): boolean {
  return status.feedsGroup;
}

/**
 * Cold plants that produce a commodity with an active group deficit should
 * reopen immediately, even before open-market prices cross the general restart bar.
 */
export function shouldReopenForGroupSupply(status: GroupSupplySectorStatus): boolean {
  return status.hasDeficit;
}

/**
 * Reinvestment capex priority tier for a supply-directed subsidiary:
 *   2 — active unmet group deficit (`missingUnits > 0`)
 *   1 — ongoing group commodity supply (`neededUnits > 0`)
 *   0 — unrelated to group input needs
 */
export function groupSupplyReinvestPriority(status: GroupSupplySectorStatus): 0 | 1 | 2 {
  if (status.hasDeficit) return 2;
  if (status.feedsGroup) return 1;
  return 0;
}
