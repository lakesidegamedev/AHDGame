/**
 * Group input needs by commodity, read from member sectors' last settled
 * input receipts. Read only for subsidiaries directed to supply their group.
 */
import { sectorOutputCommodities } from "@/lib/corporations/commodityDominanceContext";
import type { CorporateSector } from "@/lib/db/types";

export interface GroupSupplyNeed {
  neededUnits: number;
  missingUnits: number;
}

export type GroupSupplyNeeds = ReadonlyMap<string, GroupSupplyNeed>;

export interface GroupSupplyNeedSector {
  corporationId?: { toString(): string } | string | null;
  producerSettlement?: {
    inputReceipts?: readonly {
      commodity: string;
      neededUnits: number;
      missingUnits: number;
    }[];
  } | null;
}

const ZERO_NEED: GroupSupplyNeed = { neededUnits: 0, missingUnits: 0 };

/** Sum each group's input receipts by commodity, one map per root id. */
export function buildGroupSupplyNeedsByRoot(
  membership: { membersByRootId: ReadonlyMap<string, readonly string[]> } | undefined,
  sectors: readonly GroupSupplyNeedSector[]
): Map<string, Map<string, GroupSupplyNeed>> {
  const rootByCorpId = new Map<string, string>();
  for (const [rootId, members] of membership?.membersByRootId ?? [])
    for (const memberId of members) rootByCorpId.set(memberId, rootId);
  const byRoot = new Map<string, Map<string, GroupSupplyNeed>>();
  for (const sector of sectors) {
    const corpId = sector.corporationId?.toString();
    const rootId = corpId ? rootByCorpId.get(corpId) : undefined;
    if (!rootId) continue;
    for (const row of sector.producerSettlement?.inputReceipts ?? []) {
      if (!(row.neededUnits > 0)) continue;
      let needs = byRoot.get(rootId);
      if (!needs) {
        needs = new Map();
        byRoot.set(rootId, needs);
      }
      const current = needs.get(row.commodity) ?? ZERO_NEED;
      needs.set(row.commodity, {
        neededUnits: current.neededUnits + row.neededUnits,
        missingUnits:
          current.missingUnits +
          (Number.isFinite(row.missingUnits) ? Math.max(0, row.missingUnits) : 0),
      });
    }
  }
  return byRoot;
}

/** Group need met by a set of output commodities; missing units mean unmet group demand. */
export function groupNeedForOutputs(
  outputs: readonly string[],
  needs: GroupSupplyNeeds | undefined
): GroupSupplyNeed {
  if (!needs || needs.size === 0) return ZERO_NEED;
  let neededUnits = 0;
  let missingUnits = 0;
  for (const commodity of outputs) {
    const row = needs.get(commodity);
    if (!row) continue;
    neededUnits += row.neededUnits;
    missingUnits += row.missingUnits;
  }
  return { neededUnits, missingUnits };
}

/** Group need met by one sector's current output mix. */
export function groupNeedForSector(
  sector: Pick<
    CorporateSector,
    "sectorType" | "strategyId" | "transitionFromStrategyId" | "transitionStartTurn"
  >,
  needs: GroupSupplyNeeds | undefined,
  turn: number
): GroupSupplyNeed {
  if (!needs || needs.size === 0) return ZERO_NEED;
  return groupNeedForOutputs(sectorOutputCommodities(sector, turn), needs);
}

/** Group need met by the standard recipe of one sector type, for entry and conversion. */
export function groupNeedForLane(
  sectorType: CorporateSector["sectorType"],
  needs: GroupSupplyNeeds | undefined,
  turn: number
): GroupSupplyNeed {
  if (!needs || needs.size === 0) return ZERO_NEED;
  return groupNeedForOutputs(
    sectorOutputCommodities(
      { sectorType, strategyId: null, transitionFromStrategyId: null, transitionStartTurn: null },
      turn
    ),
    needs
  );
}
