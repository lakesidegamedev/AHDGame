import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Corporation } from "@/lib/db/types";
import { nppAutonomyAtLeast, withNppAutonomySnapshot } from "@/lib/nppAutonomy/featureFlag";
import { NPP_ENGINE_6_LEVEL, NPP_ENGINE_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import {
  canUnlock,
  getTreeForType,
  getSectorTechEffectBreakdown,
} from "@/lib/techTree/rules/selectors";
import { sumStrengthGrants } from "@/lib/constants/techTree/effects";
import { techNodeCashCost, type TechPlantBasis } from "@/lib/constants/techTree/costs";
import type { TechTreeNode } from "@/lib/constants/techTree/nodes";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import type { TechUnlockLedgerInput } from "@/lib/corporations/techTree/techUnlockLedger";
import { frontierResearchInc } from "@/lib/corporations/techTree/frontierResearch";
import type { LegacyTechContext } from "@/lib/techTree/rules/legacyTech";
import { inputEfficiencyHeadroom } from "@/lib/techTree/rules/inputEfficiencyHeadroom";
import {
  scoreV7TechNode,
  type V7TechBottleneckSignals,
} from "@/lib/nppAutonomy/v7/rules/smarterCorporations";

/**
 * Pick one deterministic, affordable node per turn. Sector-lane nodes win ties
 * because they fit the corporation's industry; deeper nodes win within a lane.
 */
export function pickBestNppTechNode(
  corp: Corporation,
  currentYear: number,
  dailyGrossRevenue: number,
  options: {
    cashReserve?: number;
    cashFloorLocal?: number;
    plantBasis?: TechPlantBasis | null;
    /** Lets the pick value input reduction against the corporation's researched cap. */
    legacy?: LegacyTechContext;
    /** NPP engine 7: rank candidate tech nodes against operational bottlenecks. */
    v7Bottleneck?: V7TechBottleneckSignals;
  } = {}
): { node: TechTreeNode; cashCost: number } | null {
  const rdScore = corp.rdScore ?? 0;
  const cashAvailable = Math.max(
    0,
    (corp.liquidCapital ?? 0) - Math.max(0, options.cashReserve ?? 0)
  );
  const researchedInputBonus = options.legacy
    ? getSectorTechEffectBreakdown(
        corp,
        corp.type as Parameters<typeof getSectorTechEffectBreakdown>[1],
        currentYear,
        options.legacy
      ).researched.inputEfficiencyBonus
    : undefined;
  const candidates = getTreeForType(corp.type as Corporation["type"])
    // Input reduction beyond the cap adds nothing, and unlockTechNode refuses such nodes.
    .filter(
      (node) =>
        researchedInputBonus === undefined ||
        !inputEfficiencyHeadroom(node.effects, node.lane, researchedInputBonus).noRemainingBenefit
    )
    .map((node) => ({
      node,
      cashCost: techNodeCashCost(
        node,
        dailyGrossRevenue,
        options.cashFloorLocal ?? 0,
        options.plantBasis,
        researchedInputBonus
      ),
    }))
    .filter(
      ({ node, cashCost }) =>
        // The two affordability gates are the cheapest ones and reject most of
        // the tree, while `canUnlock` re-derives the decade set and the lane
        // topology per node. Same rule, checked before paying for the rest.
        rdScore >= node.cost &&
        cashAvailable >= cashCost &&
        canUnlock(corp, node.id, currentYear, { rdScore, cashAvailable, cashCost }).ok
    )
    .sort((a, b) => {
      if (options.v7Bottleneck) {
        const diff =
          scoreV7TechNode(b.node, options.v7Bottleneck) -
          scoreV7TechNode(a.node, options.v7Bottleneck);
        if (diff !== 0) return diff;
      }
      if (a.node.lane !== b.node.lane) return a.node.lane === "sector" ? -1 : 1;
      return b.node.cost - a.node.cost;
    });
  return candidates[0] ?? null;
}

/** One corp bulkWrite entry for the NPP sector-tech-tree auto-unlock. */
export interface NppTechCorpUpdate {
  filter: {
    _id: ObjectId;
    unlockedTechNodeIds?: { $ne: string };
    rdScore?: { $gte: number };
    liquidCapital?: { $gte: number };
  };
  update: {
    $set?: Record<string, unknown>;
    $inc?: Record<string, number>;
    $addToSet?: { unlockedTechNodeIds: string };
  };
}

/**
 * Sector tech tree: auto-unlock one node per turn when affordable. Runs as a
 * separate op from the budget decision (same _id); bulkWrite applies both.
 * The $addToSet plus not-already-owned filter mirror the player unlock's atomic
 * guard against concurrent double-adds or stale arrays.
 */
export function maybePushNppTechUnlock(args: {
  corp: Corporation;
  /** Already-daily gross revenue, converted into the corporation's currency. */
  dailyGrossRevenueLocal: number;
  /** Era-scaled minimum node cash price in the corp's currency (#1506). */
  techCashFloorLocal?: number;
  /** Per-turn plant P&L the node price is valued against. */
  techPlantBasis?: TechPlantBasis | null;
  /** Era context for reading the corporation's researched input-reduction cap. */
  techLegacy?: LegacyTechContext;
  techCurrentYear: number;
  turn: number;
  now: Date;
  corpUpdates: NppTechCorpUpdate[];
  liquidCapitalDelta?: number;
  cashReserve?: number;
  /**
   * Ledger intents for `flushNppTechUnlockLedger`. The cash op above still
   * owns the debit; this records what to verify and log after the corporation
   * bulkWrite applies, so autonomous unlocks get the same finance-history
   * debit as manual ones.
   */
  techLedger?: TechUnlockLedgerInput[];
  /** NPP engine 7: operational bottleneck signals for smart tech-node targeting. */
  v7Bottleneck?: V7TechBottleneckSignals;
}): void {
  const { corp, techCurrentYear, turn, now } = args;
  const cashAfterDecision = Math.max(0, (corp.liquidCapital ?? 0) + (args.liquidCapitalDelta ?? 0));
  const pick = pickBestNppTechNode(
    { ...corp, liquidCapital: cashAfterDecision },
    techCurrentYear,
    args.dailyGrossRevenueLocal,
    {
      cashReserve: args.cashReserve,
      cashFloorLocal: args.techCashFloorLocal,
      plantBasis: args.techPlantBasis,
      legacy: args.techLegacy,
      v7Bottleneck: args.v7Bottleneck,
    }
  );
  if (!pick) return;
  const { node: techNode, cashCost } = pick;
  const grants = sumStrengthGrants(techNode.effects);
  const techInc: Record<string, number> = {
    rdScore: -techNode.cost,
    liquidCapital: -cashCost,
    ...frontierResearchInc(techNode.decadeId, techNode.cost),
  };
  if (grants.marketingStrength > 0) techInc.marketingStrength = grants.marketingStrength;
  if (grants.logisticsStrength > 0) techInc.logisticsStrength = grants.logisticsStrength;
  const committing = !(corp.techDecadeLane ?? {})[techNode.decadeId];
  const techSet: Record<string, unknown> = { updatedAt: now };
  if (committing) {
    techSet[`techDecadeLane.${techNode.decadeId}`] = techNode.lane;
    techSet[`techDecadeChosenTurn.${techNode.decadeId}`] = turn;
  }
  args.corpUpdates.push({
    filter: {
      _id: corp._id,
      unlockedTechNodeIds: { $ne: techNode.id },
      rdScore: { $gte: techNode.cost },
      ...(cashCost > 0 ? { liquidCapital: { $gte: cashCost } } : {}),
    },
    update: {
      $set: techSet,
      $inc: techInc,
      $addToSet: { unlockedTechNodeIds: techNode.id },
    },
  });
  args.techLedger?.push({
    corporationId: corp._id,
    corporationName: corp.name ?? "Corporation",
    corporationSequentialId: corp.sequentialId,
    nodeId: techNode.id,
    nodeName: techNode.name,
    decadeId: techNode.decadeId,
    lane: techNode.lane,
    slot: techNode.slot,
    rdCost: techNode.cost,
    cashCost,
    currencyCode: resolveCorpLiquidCurrencyCode(corp) ?? "USD",
    turn,
    createdAt: now,
    alreadyOwned: [...(corp.unlockedTechNodeIds ?? [])],
    marketingGrant: grants.marketingStrength,
    logisticsGrant: grants.logisticsStrength,
    committing,
  });
}

/**
 * Snapshot Engine 6 and Engine 7 flags per country inside one autonomy read.
 */
export async function loadCountryNppEngineLevels(
  db: Db,
  countryIds: readonly CountryId[]
): Promise<{ engineSix: Map<string, boolean>; engineSeven: Map<string, boolean> }> {
  return withNppAutonomySnapshot(db, async () => {
    const engineSix = new Map<string, boolean>();
    const engineSeven = new Map<string, boolean>();
    const [levelsSix, levelsSeven] = await Promise.all([
      Promise.all(countryIds.map((id) => nppAutonomyAtLeast(db, id, NPP_ENGINE_6_LEVEL))),
      Promise.all(countryIds.map((id) => nppAutonomyAtLeast(db, id, NPP_ENGINE_LEVEL))),
    ]);
    countryIds.forEach((id, index) => {
      engineSix.set(id, levelsSix[index] === true);
      engineSeven.set(id, levelsSeven[index] === true);
    });
    return { engineSix, engineSeven };
  });
}
