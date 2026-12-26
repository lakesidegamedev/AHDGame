/**
 * Technology transfer on a subsidiary spin-off.
 *
 * A parent may leave researched technology with a new subsidiary. Each node
 * costs at least its R&D cost at the standard tech asset rate, plus any
 * optional premium the parent sets. The parent loses the nodes and must
 * research them again.
 */
import type { Corporation } from "@/lib/db/types/corporation";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { TECH_ASSET_VALUE_PER_RD_ANCHOR } from "@/lib/constants/corporations";
import type { TechLane, TechTreeNode } from "@/lib/constants/techTree/nodes";
import { sumStrengthGrants } from "@/lib/constants/techTree/effects";
import {
  autoGrantedNodeIds,
  getTreeForType,
  getUnlockedNodes,
} from "@/lib/techTree/rules/selectors";
import { frontierResearchInc } from "@/lib/corporations/techTree/frontierResearch";

export type TechTransferCorp = Pick<
  Corporation,
  | "type"
  | "unlockedTechNodeIds"
  | "techDecadeLane"
  | "techDecadeChosenTurn"
  | "frontierResearchSpent"
>;

export interface TransferableTechNodeWithType extends TechTreeNode {
  /** Which operating sector type's tree surfaced this node (undefined for generic lane). */
  sectorType?: OperatingSectorType;
}

/**
 * Nodes the parent owns that a new subsidiary operating `subsidiaryTypes` can
 * inherit: the parent's unlocked nodes inside any of the spun-off sector trees,
 * minus the passed-decade baseline every new corporation is granted free.
 */
export function transferableTechNodesForTypes(
  parent: TechTransferCorp,
  subsidiaryTypes: readonly OperatingSectorType[],
  currentYear: number
): TransferableTechNodeWithType[] {
  const owned = new Set(parent.unlockedTechNodeIds ?? []);
  if (owned.size === 0 || subsidiaryTypes.length === 0) return [];
  const uniqueTypes = [...new Set(subsidiaryTypes)];
  const free = new Set(uniqueTypes.flatMap((type) => autoGrantedNodeIds(type, currentYear)));
  const byId = new Map<string, TransferableTechNodeWithType>();
  for (const type of uniqueTypes) {
    for (const node of getTreeForType(type)) {
      if (!owned.has(node.id) || free.has(node.id) || byId.has(node.id)) continue;
      byId.set(node.id, {
        ...node,
        ...(node.lane === "sector" ? { sectorType: type } : {}),
      });
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      a.decadeId.localeCompare(b.decadeId) || a.lane.localeCompare(b.lane) || a.slot - b.slot
  );
}

/**
 * Nodes the parent owns that the new subsidiary can inherit: the parent's
 * unlocked nodes inside the subsidiary's tree, minus the passed-decade
 * baseline every new corporation is granted free.
 */
export function transferableTechNodes(
  parent: TechTransferCorp,
  subsidiaryType: OperatingSectorType,
  currentYear: number
): TechTreeNode[] {
  const owned = new Set(parent.unlockedTechNodeIds ?? []);
  if (owned.size === 0) return [];
  const free = new Set(autoGrantedNodeIds(subsidiaryType, currentYear));
  return getTreeForType(subsidiaryType)
    .filter((node) => owned.has(node.id) && !free.has(node.id))
    .sort(
      (a, b) =>
        a.decadeId.localeCompare(b.decadeId) || a.lane.localeCompare(b.lane) || a.slot - b.slot
    );
}

/**
 * Mandatory minimum transfer price in anchor money: the sum of each node's
 * R&D cost valued at TECH_ASSET_VALUE_PER_RD_ANCHOR.
 */
export function techTransferMinimumAnchor(nodes: readonly Pick<TechTreeNode, "cost">[]): number {
  const rdCost = nodes.reduce((sum, node) => sum + (node.cost > 0 ? node.cost : 0), 0);
  return Math.round(rdCost * TECH_ASSET_VALUE_PER_RD_ANCHOR);
}

/** One-time strength grants that move with the transferred nodes. */
export function techTransferStrengthGrants(nodes: readonly TechTreeNode[]): {
  marketingStrength: number;
  logisticsStrength: number;
} {
  return sumStrengthGrants(nodes.flatMap((node) => node.effects));
}

/** Frontier research points that move with the transferred nodes. */
export function techTransferFrontierResearch(nodes: readonly TechTreeNode[]): number {
  return nodes.reduce(
    (sum, node) => sum + (frontierResearchInc(node.decadeId, node.cost).frontierResearchSpent ?? 0),
    0
  );
}

/** Lane and chosen-turn commitments the subsidiary inherits per transferred decade. */
export function techTransferDecadeCommitments(
  parent: TechTransferCorp,
  nodes: readonly TechTreeNode[],
  turn: number
): { lanes: Record<string, TechLane>; chosenTurns: Record<string, number> } {
  const lanes: Record<string, TechLane> = {};
  const chosenTurns: Record<string, number> = {};
  for (const node of nodes) {
    if (lanes[node.decadeId]) continue;
    lanes[node.decadeId] = parent.techDecadeLane?.[node.decadeId] ?? node.lane;
    chosenTurns[node.decadeId] = parent.techDecadeChosenTurn?.[node.decadeId] ?? turn;
  }
  return { lanes, chosenTurns };
}

/** Decades whose lane commitment the parent clears because it keeps no node there. */
export function parentClearedTechDecades(
  parent: TechTransferCorp,
  transferredNodeIds: readonly string[]
): string[] {
  const moved = new Set(transferredNodeIds);
  const owned = getUnlockedNodes(parent);
  const remainingDecades = new Set(
    owned.filter((node) => !moved.has(node.id)).map((node) => node.decadeId)
  );
  const cleared = new Set<string>();
  for (const node of owned) {
    if (moved.has(node.id) && !remainingDecades.has(node.decadeId)) cleared.add(node.decadeId);
  }
  return [...cleared];
}
